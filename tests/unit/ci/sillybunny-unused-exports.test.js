import { describe, expect, test } from '@jest/globals';
import * as acorn from 'acorn';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
// Exclude this file from callers so names in its fixtures do not count as callers.
const thisFile = path.relative(repoRoot, fileURLToPath(import.meta.url)).split(path.sep).join('/');

const CALLER_ROOTS = ['public', 'src', 'scripts', 'tests', 'plugins', 'default'];
const CALLER_EXTENSIONS = /\.(?:js|mjs|cjs|html)$/;
// The page calls the hooks that an extension manifest names as module[name], so a manifest is a caller.
const EXTENSION_MANIFEST = /^public\/scripts\/extensions\/[^/]+\/manifest\.json$/;
// The Android fixtures import server modules. The folder holds build output that is large or absent, so read `.mjs` files only.
const ANDROID_ROOT = 'android';
const ANDROID_CALLER_EXTENSIONS = /\.mjs$/;
const SKIPPED_FOLDERS = new Set([
    'node_modules',
    '.git',
    'dist',
    'build',
    '.gradle',
    'coverage',
    'playwright-report',
    'test-results',
    'out',
    'node-out',
    'bun-out',
    'npm-out',
    'cache',
]);

// Library code cannot import a SillyBunny module, and its bundles are large, so it is neither a module nor a caller.
const LIBRARY_FOLDERS = [
    'public/lib/',
    'public/scripts/extensions/sillybunny-debugger/lib/',
];
// Vendored extensions are not SillyBunny modules, and changing them adds diff to future vendor updates. They still import
// SillyBunny helpers, so they stay callers, as Quick Image Gen and third-party extensions do.
const VENDORED_FOLDERS = [
    'public/scripts/extensions/guided-generations/',
    'public/scripts/extensions/input-history/',
    'public/scripts/extensions/quick-image-gen/',
    'public/scripts/extensions/third-party/',
];
const NOT_MODULE_FOLDERS = [...LIBRARY_FOLDERS, ...VENDORED_FOLDERS];

const MODULE_ROOTS = ['public/scripts/', 'src/', 'scripts/'];
const IN_CHAT_AGENTS_FOLDER = 'public/scripts/extensions/in-chat-agents/';

// Match SillyBunny-owned prefixes and folders so upstream SillyTavern files stay out of unused-export checks during upstream syncs.
const SILLYBUNNY_MODULE_PATTERNS = [
    /(?:^|\/)sillybunny-[^/]*/,
    /^public\/scripts\/[^/]+-lifecycle\//,
    /^public\/scripts\/(?:card-script-sandbox|tooling-ui-hydration|topbar-extension-slot)\//,
    /^public\/scripts\/extensions\/(?:in-chat-agents|prompt-inspector)\//,
    /^public\/scripts\/extensions\/connection-manager\/profile-/,
    /^public\/scripts\/extensions\/expressions\/(?:chat-style-sprites|expression-sprite-bridge|expressions-agent)/,
    /^public\/scripts\/(?:card-script|generation|world-info)-/,
    /^public\/scripts\/novelai-precise-reference(?:-|\.)/,
    /^src\/(?:chat|conversation|entity|external-media|file|generation|provider|server-admin|server-plugin)-/,
    /^src\/endpoints\/backends\/koboldcpp-/,
];

const SILLYBUNNY_MODULE_FILES = new Set([
    'public/scripts/auto-fix-markdown.js',
    'public/scripts/character-chat-resolver.js',
    'public/scripts/character-save-guard.js',
    'public/scripts/chat-backup-sequence.js',
    'public/scripts/chat-label.js',
    'public/scripts/chat-reload-guard.js',
    'public/scripts/chat-save-guard.js',
    'public/scripts/chat-scroll-edges.js',
    'public/scripts/conversation-commit-plan.js',
    'public/scripts/csrf-token-refresh.js',
    'public/scripts/data-maid-dialog.js',
    'public/scripts/deferred-module.js',
    'public/scripts/deferred-panel.js',
    'public/scripts/extension-load-errors.js',
    'public/scripts/extensions/helper-prefill.js',
    'public/scripts/extensions/quick-reply/src/quick-reply-set-list.js',
    'public/scripts/extensions/quick-reply/src/shared.js',
    'public/scripts/extensions/quick-reply/src/ui/ctx/MenuViewport.js',
    'public/scripts/extensions/vectors/settings-utils.js',
    'public/scripts/group-turn-routing.js',
    'public/scripts/image-model-catalogs.js',
    'public/scripts/in-chat-agent-inspection.js',
    'public/scripts/linkapi-utils.js',
    'public/scripts/local-url-utils.js',
    'public/scripts/markdown-engine.js',
    'public/scripts/mobile-send-button.js',
    'public/scripts/mobile-streaming.js',
    'public/scripts/moving-ui-viewport.js',
    'public/scripts/novelai-image-models.js',
    'public/scripts/ooc-blocks.js',
    'public/scripts/openai-model-capabilities.js',
    'public/scripts/openai-preset-utils.js',
    'public/scripts/openai-prompt-budget.js',
    'public/scripts/performance-loader.js',
    'public/scripts/preset-select-touch-guard.js',
    'public/scripts/prompt-manager-order.js',
    'public/scripts/prompt-token-counts.js',
    'public/scripts/quick-context-size-enhancer.js',
    'public/scripts/reasoning-token-accounting.js',
    'public/scripts/resumable-generation.js',
    'public/scripts/sampler-storage.js',
    'public/scripts/sampling-parameter-policy.js',
    'public/scripts/server-generations.js',
    'public/scripts/server-restart-monitor.js',
    'public/scripts/service-tiers.js',
    'public/scripts/slash-commands/SlashCommandParserConfig.js',
    'public/scripts/slash-commands/SlashCommandRuntimeUtils.js',
    'public/scripts/sortable-handle-classes.js',
    'public/scripts/textgen-startup-status.js',
    'public/scripts/tool-call-recurse-limit.js',
    'public/scripts/util/abort-error.js',
    'public/scripts/util/escape-regex.js',
    'public/scripts/viewport-coordinator.js',
    'src/android-app-gate.js',
    'src/character-index.js',
    'src/character-save-guard.js',
    'src/connection-state-checker.js',
    'src/durable-file-write.js',
    'src/encryption.js',
    'src/endpoints/chat-archive.js',
    'src/endpoints/image-models.js',
    'src/endpoints/in-chat-agents.js',
    'src/endpoints/server-admin.js',
    'src/frontend-assets.js',
    'src/gemini-long-decode.js',
    'src/image-file-type.js',
    'src/install-type.js',
    'src/jimp-safe.js',
    'src/llm-payload-log.js',
    'src/loopback-request.js',
    'src/middleware/frontend-assets.js',
    'src/middleware/launchToken.js',
    'src/middleware/requireHttps.js',
    'src/middleware/response-compression.js',
    'src/middleware/restartCacheClear.js',
    'src/middleware/sessionAuth.js',
    'src/middleware/uploadStorage.js',
    'src/node-compile-cache.js',
    'src/npm-launcher.js',
    'src/outbound-keep-alive.js',
    'src/path-containment.js',
    'src/png/extract.js',
    'src/prebuilt-lib.js',
    'src/private-address-forms.js',
    'src/prompt-caching.js',
    'src/reasoning-effort.js',
    'src/request-cancellation.js',
    'src/resumable-generations.js',
    'src/route-errors.js',
    'src/runtime.js',
    'src/server-boot-marker.js',
    'src/server-listen.js',
    'src/server-log-buffer.js',
    'src/server-supervisor.js',
    'src/settings-version.js',
    'src/shutdown.js',
    'src/sidecar-json-store.js',
    'src/sqlite-cache.js',
    'src/stored-media-headers.js',
    'src/stream-disconnect-guard.js',
    'src/transformers-image.js',
    'src/vectors/common.js',
    'src/version-info.js',
    'src/zip-native-deflate.js',
]);

// Build scripts that match an export declaration by source pattern instead of ESM import.
const BUILD_TOOL_EXPORT_CONTRACTS = new Map([
    // scripts/art/lib/keys.js reads and rewrites this declaration during art cache key bumps, and tests/e2e/art/art-motion.e2e.js re-exports it in a route shim.
    ['public/scripts/sillybunny-home/art-sources.js', new Set(['ART_VERSION'])],
]);

// The release-asset tests write this shim from strings, so its import is not an ESM node in the caller source.
const TEST_SCRIPT_EXPORT_CONTRACTS = new Map([
    ['scripts/seed-release-assets.js', [{ caller: 'tests/support/helpers/release-tarball-fixtures.js', name: 'parseSeedReleaseAssetsArgs' }]],
]);

// Ratchet ceiling for exports imported only by tests. Lower this constant whenever a test-only export is removed or gains a production caller.
const MAX_TESTS_ONLY_EXPORTS = 705;

function startsWithAny(relativePath, folders) {
    return folders.some(folder => relativePath.startsWith(folder));
}

function isSillyBunnyModule(relativePath) {
    if (!/\.(?:js|mjs)$/.test(relativePath) || startsWithAny(relativePath, NOT_MODULE_FOLDERS)) {
        return false;
    }
    if (relativePath.startsWith('scripts/')) {
        return true;
    }
    if (!MODULE_ROOTS.some(root => relativePath.startsWith(root))) {
        return false;
    }
    return SILLYBUNNY_MODULE_FILES.has(relativePath) || SILLYBUNNY_MODULE_PATTERNS.some(pattern => pattern.test(relativePath));
}

function isTestCaller(relativePath) {
    return relativePath.startsWith('tests/')
        || relativePath.startsWith('scripts/art/test/')
        || relativePath.startsWith('scripts/art/test-support/');
}

function listFiles(folder, isCaller, found, root = repoRoot) {
    if (!fs.existsSync(path.join(root, folder))) {
        return found;
    }
    for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
        if (SKIPPED_FOLDERS.has(entry.name) || entry.isSymbolicLink()) {
            continue;
        }
        const relativePath = `${folder}/${entry.name}`;
        if (entry.isDirectory()) {
            listFiles(relativePath, isCaller, found, root);
        } else if (isCaller(relativePath) && !startsWithAny(relativePath, LIBRARY_FOLDERS) && relativePath !== thisFile) {
            found.push(relativePath);
        }
    }
    return found;
}

function listRootFiles(isCaller, root = repoRoot) {
    const found = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isFile() || entry.isSymbolicLink()) {
            continue;
        }
        if (isCaller(entry.name) && entry.name !== thisFile) {
            found.push(entry.name);
        }
    }
    return found;
}

function parseSource(source) {
    try {
        return acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
    } catch {
        return acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
    }
}

function tryParseSource(source) {
    try {
        return parseSource(source);
    } catch {
        return null;
    }
}

function getExportName(node) {
    if (!node) return null;
    if (node.type === 'Identifier') return node.name;
    if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
    return null;
}

function collectPatternNames(pattern, names) {
    if (!pattern) return;
    switch (pattern.type) {
        case 'Identifier':
            names.add(pattern.name);
            break;
        case 'ObjectPattern':
            for (const prop of pattern.properties) {
                if (prop.type === 'RestElement') collectPatternNames(prop.argument, names);
                else collectPatternNames(prop.value, names);
            }
            break;
        case 'ArrayPattern':
            for (const element of pattern.elements) {
                if (element) collectPatternNames(element, names);
            }
            break;
        case 'AssignmentPattern':
            collectPatternNames(pattern.left, names);
            break;
        case 'RestElement':
            collectPatternNames(pattern.argument, names);
            break;
    }
}

function extractObjectPatternKeys(pattern) {
    if (!pattern || pattern.type !== 'ObjectPattern') return null;
    const keys = new Set();
    for (const prop of pattern.properties) {
        if (prop.type === 'RestElement') return null;
        if (prop.computed) {
            if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') keys.add(prop.key.value);
            else return null;
        } else if (prop.key.type === 'Identifier') {
            keys.add(prop.key.name);
        } else if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') {
            keys.add(prop.key.value);
        } else {
            return null;
        }
    }
    return keys;
}

function walkAst(node, visitor, parent = null, parentKey = null) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
        for (let index = 0; index < node.length; index++) {
            walkAst(node[index], visitor, parent, parentKey);
        }
        return;
    }
    if (typeof node.type === 'string') {
        visitor(node, parent, parentKey);
        for (const key of Object.keys(node)) {
            if (key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
            walkAst(node[key], visitor, node, key);
        }
    }
}

function extractExportedNames(source) {
    const ast = parseSource(source);
    const names = new Set();
    for (const node of ast.body) {
        if (node.type === 'ExportNamedDeclaration') {
            if (node.declaration) {
                const decl = node.declaration;
                if (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') {
                    if (decl.id) names.add(decl.id.name);
                } else if (decl.type === 'VariableDeclaration') {
                    for (const declarator of decl.declarations) {
                        collectPatternNames(declarator.id, names);
                    }
                }
            }
            for (const spec of node.specifiers) {
                const exportedName = getExportName(spec.exported);
                if (exportedName) names.add(exportedName);
            }
        } else if (node.type === 'ExportDefaultDeclaration') {
            names.add('default');
        } else if (node.type === 'ExportAllDeclaration' && node.exported) {
            const exportedName = getExportName(node.exported);
            if (exportedName) names.add(exportedName);
        }
    }
    return names;
}

function resolveSpecifier(fromFile, rawSpecifier, existingFiles) {
    if (typeof rawSpecifier !== 'string') return null;
    const clean = rawSpecifier.split(/[?#]/, 1)[0];
    if (!clean) return null;
    let candidate = null;
    if (clean.startsWith('./') || clean.startsWith('../')) {
        candidate = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), clean));
    } else if (clean.startsWith('/') && !clean.startsWith('//')) {
        const underPublic = `public/${clean.slice(1)}`;
        if (existingFiles.has(underPublic)) return underPublic;
        const underRoot = clean.slice(1);
        if (existingFiles.has(underRoot)) return underRoot;
        candidate = underPublic;
    } else if (clean.startsWith('public/') || clean.startsWith('src/') || clean.startsWith('scripts/') || clean.startsWith('tests/')) {
        candidate = clean;
    } else {
        return null;
    }
    if (existingFiles.has(candidate)) return candidate;
    if (existingFiles.has(`${candidate}.js`)) return `${candidate}.js`;
    if (existingFiles.has(`${candidate}.mjs`)) return `${candidate}.mjs`;
    if (existingFiles.has(`${candidate}/index.js`)) return `${candidate}/index.js`;
    return null;
}

function evalStaticString(node, stringBindings) {
    if (!node) return null;
    if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
    if (node.type === 'Identifier' && stringBindings.has(node.name)) return stringBindings.get(node.name);
    if (node.type === 'BinaryExpression' && node.operator === '+') {
        const left = evalStaticString(node.left, stringBindings);
        const right = evalStaticString(node.right, stringBindings);
        if (left !== null && right !== null) return left + right;
    }
    if (node.type === 'TemplateLiteral') {
        let result = '';
        for (let index = 0; index < node.quasis.length; index++) {
            result += node.quasis[index].value.cooked ?? node.quasis[index].value.raw;
            if (index < node.expressions.length) {
                const value = evalStaticString(node.expressions[index], stringBindings);
                if (value === null) {
                    if (/[?#]/.test(result)) return result.split(/[?#]/, 1)[0];
                    return null;
                }
                result += value;
            }
        }
        return result;
    }
    return null;
}

function resolveUrlOrPathExpr(fromFile, node, stringBindings, urlBindings, existingFiles) {
    if (!node) return null;
    if (
        node.type === 'CallExpression'
        && node.callee.type === 'MemberExpression'
        && node.callee.object?.name === 'JSON'
        && node.callee.property?.name === 'stringify'
        && node.arguments.length >= 1
    ) {
        return resolveUrlOrPathExpr(fromFile, node.arguments[0], stringBindings, urlBindings, existingFiles);
    }
    if (node.type === 'Identifier' && urlBindings.has(node.name)) {
        return urlBindings.get(node.name);
    }
    const staticValue = evalStaticString(node, stringBindings);
    if (staticValue !== null) {
        const resolved = resolveSpecifier(fromFile, staticValue, existingFiles);
        if (resolved) return resolved;
    }
    if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' && node.property.name === 'href') {
        return resolveUrlOrPathExpr(fromFile, node.object, stringBindings, urlBindings, existingFiles);
    }
    if (node.type === 'NewExpression' && node.callee.type === 'Identifier' && node.callee.name === 'URL' && node.arguments.length >= 1) {
        const arg0 = evalStaticString(node.arguments[0], stringBindings);
        if (arg0 !== null) {
            if (node.arguments.length === 1) return resolveSpecifier(fromFile, arg0, existingFiles);
            const arg1 = node.arguments[1];
            if (arg1.type === 'MemberExpression' && arg1.object?.type === 'MetaProperty' && arg1.property?.name === 'url') {
                return resolveSpecifier(fromFile, arg0, existingFiles);
            }
            const relative = resolveSpecifier(fromFile, arg0, existingFiles);
            if (relative) return relative;
            const fromRoot = resolveSpecifier('index.js', arg0.startsWith('.') ? arg0 : `./${arg0.replace(/^\/+/, '')}`, existingFiles);
            if (fromRoot) return fromRoot;
        }
    }
    if (
        node.type === 'CallExpression'
        && node.callee.type === 'Identifier'
        && (node.callee.name === 'pathToFileURL' || node.callee.name === 'fileURLToPath')
        && node.arguments.length >= 1
    ) {
        return resolveUrlOrPathExpr(fromFile, node.arguments[0], stringBindings, urlBindings, existingFiles);
    }
    if (node.type === 'CallExpression') {
        const calleeName = node.callee.type === 'Identifier'
            ? node.callee.name
            : (node.callee.type === 'MemberExpression' && !node.callee.computed && node.callee.property.type === 'Identifier' ? node.callee.property.name : null);
        if (calleeName === 'pub' && node.arguments.length >= 1) {
            const spec = evalStaticString(node.arguments[0], stringBindings);
            if (spec) return resolveSpecifier('public/index.js', spec.startsWith('.') || spec.startsWith('/') ? spec : `./${spec}`, existingFiles);
        }
        if (calleeName === 'srcPath' && node.arguments.length >= 1) {
            const spec = evalStaticString(node.arguments[0], stringBindings);
            if (spec) return resolveSpecifier('src/index.js', spec.startsWith('.') || spec.startsWith('/') ? spec : `./${spec}`, existingFiles);
        }
        if ((calleeName === 'join' || calleeName === 'resolve') && node.arguments.length >= 2) {
            const parts = [];
            for (const arg of node.arguments) {
                const part = evalStaticString(arg, stringBindings);
                if (part !== null) parts.push(part);
            }
            if (parts.length > 0) {
                const joined = path.posix.normalize(parts.join('/'));
                return resolveSpecifier('index.js', joined.startsWith('.') ? joined : `./${joined}`, existingFiles)
                    ?? resolveSpecifier(fromFile, joined, existingFiles)
                    ?? resolveSpecifier('public/index.js', `./${joined}`, existingFiles);
            }
        }
    }
    if (node.type === 'TemplateLiteral' && node.quasis.length === 2 && node.expressions.length === 1) {
        const prefix = node.quasis[0].value.cooked ?? '';
        const suffix = node.quasis[1].value.cooked ?? '';
        if (prefix === '' && (suffix.startsWith('?') || suffix.startsWith('#'))) {
            return resolveUrlOrPathExpr(fromFile, node.expressions[0], stringBindings, urlBindings, existingFiles);
        }
        if (suffix.startsWith('/scripts/') || suffix.startsWith('/public/') || suffix.startsWith('/src/')) {
            return resolveSpecifier(fromFile, suffix, existingFiles);
        }
    }
    return null;
}

function resolveDynamicFolderTargets(fromFile, node, existingFiles) {
    if (!node || node.type !== 'TemplateLiteral' || node.quasis.length !== 2 || node.expressions.length !== 1) return [];
    const prefixQuasi = node.quasis[0].value.cooked ?? '';
    const suffixQuasi = node.quasis[1].value.cooked ?? '';
    if (!prefixQuasi.endsWith('/')) return [];
    const folder = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), prefixQuasi));
    const folderPrefix = folder.endsWith('/') ? folder : `${folder}/`;
    const suffix = suffixQuasi.split(/[?#]/, 1)[0];
    const matches = [];
    for (const candidate of existingFiles) {
        if (candidate.startsWith(folderPrefix) && !candidate.slice(folderPrefix.length).includes('/') && (!suffix || candidate.endsWith(suffix))) {
            matches.push(candidate);
        }
    }
    return matches;
}

function inspectIdentifierUses(subtree, varName, declNode, { skipParamSelf = true, parentMap = null, fullAst = null, seenCalls = null } = {}) {
    const named = new Set();
    let wildcard = false;
    walkAst(subtree, (node, parent, parentKey) => {
        if (wildcard) return;
        if (node.type !== 'Identifier' || node.name !== varName) return;
        if (node === declNode) return;
        if (parent) {
            if (parent.type === 'MemberExpression' && parentKey === 'property' && !parent.computed) return;
            if (parent.type === 'Property' && parentKey === 'key' && !parent.computed) return;
            if (parent.type === 'MethodDefinition' && parentKey === 'key' && !parent.computed) return;
            if (parent.type === 'PropertyDefinition' && parentKey === 'key' && !parent.computed) return;
            if (parent.type === 'LabeledStatement' && parentKey === 'label') return;
            if (parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') return;
            if ((parent.type === 'ImportSpecifier' || parent.type === 'ImportDefaultSpecifier' || parent.type === 'ImportNamespaceSpecifier') && parentKey === 'local') return;
            if (parent.type === 'ImportSpecifier' && parentKey === 'imported') return;
            if (parent.type === 'ExportSpecifier' && parentKey === 'exported') return;
            if (parent.type === 'VariableDeclarator' && parentKey === 'id') return;
            if ((parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' || parent.type === 'ClassDeclaration' || parent.type === 'ClassExpression') && parentKey === 'id') return;
            if (skipParamSelf && (parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' || parent.type === 'ArrowFunctionExpression') && parentKey === 'params') return;
            if (parent.type === 'RestElement' && parentKey === 'argument') return;

            if (parent.type === 'AwaitExpression' && parentKey === 'argument' && parentMap && fullAst) {
                if (!seenCalls?.has(parent)) {
                    const nextSeenCalls = new Set(seenCalls);
                    nextSeenCalls.add(parent);
                    const subUses = inspectLoadedModuleExpression(node, parentMap, fullAst, nextSeenCalls);
                    if (subUses.wildcard) wildcard = true;
                    else for (const name of subUses.named) named.add(name);
                }
                return;
            }
            if (parent.type === 'MemberExpression' && parentKey === 'object') {
                if (!parent.computed && parent.property.type === 'Identifier') {
                    const propName = parent.property.name;
                    if (propName === 'then' || propName === 'catch' || propName === 'finally') {
                        const callInfo = parentMap?.get(parent);
                        if (callInfo && callInfo.node.type === 'CallExpression' && callInfo.key === 'callee') {
                            const callNode = callInfo.node;
                            if (!seenCalls?.has(callNode)) {
                                const nextSeenCalls = new Set(seenCalls);
                                nextSeenCalls.add(callNode);
                                const subUses = propName === 'then'
                                    ? inspectThenCall(callNode, parentMap, fullAst, nextSeenCalls)
                                    : inspectLoadedModuleExpression(callNode, parentMap, fullAst, nextSeenCalls);
                                if (subUses.wildcard) wildcard = true;
                                else for (const name of subUses.named) named.add(name);
                            }
                            return;
                        }
                    }
                    named.add(propName);
                    return;
                }
                if (parent.computed && parent.property.type === 'Literal' && typeof parent.property.value === 'string') {
                    named.add(parent.property.value);
                    return;
                }
                wildcard = true;
                return;
            }
            if (parent.type === 'VariableDeclarator' && parentKey === 'init' && parent.id.type === 'ObjectPattern') {
                const keys = extractObjectPatternKeys(parent.id);
                if (keys) {
                    for (const key of keys) named.add(key);
                    return;
                }
                wildcard = true;
                return;
            }
            if (parent.type === 'AssignmentExpression' && parentKey === 'right' && parent.left.type === 'ObjectPattern') {
                const keys = extractObjectPatternKeys(parent.left);
                if (keys) {
                    for (const key of keys) named.add(key);
                    return;
                }
                wildcard = true;
                return;
            }
            if (parent.type === 'UnaryExpression' && (parent.operator === '!' || parent.operator === 'typeof')) return;
            if ((parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') && parentKey === 'test') return;
            if (parent.type === 'LogicalExpression' && parentKey === 'left' && parent.operator === '&&') return;
        }
        wildcard = true;
    });
    return { named, wildcard };
}

function inspectCallbackParam(fnNode, parentMap = null, fullAst = null, seenCalls = null) {
    if (!fnNode.params || fnNode.params.length === 0) return { named: new Set(), wildcard: false };
    const firstParam = fnNode.params[0];
    if (firstParam.type === 'ObjectPattern') {
        const keys = extractObjectPatternKeys(firstParam);
        return keys ? { named: keys, wildcard: false } : { named: new Set(), wildcard: true };
    }
    if (firstParam.type === 'Identifier') {
        return inspectIdentifierUses(fnNode.body, firstParam.name, firstParam, { parentMap, fullAst, seenCalls });
    }
    return { named: new Set(), wildcard: true };
}

function inspectThenCall(callNode, parentMap, fullAst, seenCalls = null) {
    const callback = callNode.arguments[0];
    if (callback && (callback.type === 'ArrowFunctionExpression' || callback.type === 'FunctionExpression')) {
        return inspectCallbackParam(callback, parentMap, fullAst, seenCalls);
    }
    return { named: new Set(), wildcard: true };
}

function inspectLoadedModuleExpression(exprNode, parentMap, fullAst, seenCalls = null) {
    let current = exprNode;
    let parentInfo = parentMap.get(current);
    if (parentInfo && parentInfo.node.type === 'AwaitExpression' && parentInfo.key === 'argument') {
        current = parentInfo.node;
        parentInfo = parentMap.get(current);
    }
    if (parentInfo && parentInfo.node.type === 'ChainExpression' && parentInfo.key === 'expression') {
        current = parentInfo.node;
        parentInfo = parentMap.get(current);
    }
    if (!parentInfo) return { named: new Set(), wildcard: false };

    const { node: parent, key } = parentInfo;
    if (parent.type === 'ExpressionStatement') return { named: new Set(), wildcard: false };
    if (parent.type === 'UnaryExpression' && (parent.operator === 'void' || parent.operator === '!' || parent.operator === 'typeof')) return { named: new Set(), wildcard: false };
    if ((parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') && key === 'test') return { named: new Set(), wildcard: false };
    if (parent.type === 'LogicalExpression' && key === 'left' && parent.operator === '&&') return { named: new Set(), wildcard: false };

    if (parent.type === 'MemberExpression' && key === 'object') {
        if (!parent.computed && parent.property.type === 'Identifier') {
            if (parent.property.name === 'then') {
                const callInfo = parentMap.get(parent);
                if (callInfo && callInfo.node.type === 'CallExpression' && callInfo.key === 'callee') {
                    return inspectThenCall(callInfo.node, parentMap, fullAst, seenCalls);
                }
            }
            if (parent.property.name === 'catch' || parent.property.name === 'finally') {
                const callInfo = parentMap.get(parent);
                if (callInfo && callInfo.node.type === 'CallExpression' && callInfo.key === 'callee') {
                    return inspectLoadedModuleExpression(callInfo.node, parentMap, fullAst, seenCalls);
                }
            }
            return { named: new Set([parent.property.name]), wildcard: false };
        }
        if (parent.computed && parent.property.type === 'Literal' && typeof parent.property.value === 'string') {
            return { named: new Set([parent.property.value]), wildcard: false };
        }
        return { named: new Set(), wildcard: true };
    }

    if (parent.type === 'VariableDeclarator' && key === 'init') {
        if (parent.id.type === 'ObjectPattern') {
            const keys = extractObjectPatternKeys(parent.id);
            return keys ? { named: keys, wildcard: false } : { named: new Set(), wildcard: true };
        }
        if (parent.id.type === 'Identifier') {
            return inspectIdentifierUses(fullAst, parent.id.name, parent.id, { parentMap, fullAst, seenCalls });
        }
        return { named: new Set(), wildcard: true };
    }

    if (parent.type === 'AssignmentExpression' && key === 'right') {
        if (parent.left.type === 'ObjectPattern') {
            const keys = extractObjectPatternKeys(parent.left);
            return keys ? { named: keys, wildcard: false } : { named: new Set(), wildcard: true };
        }
        if (parent.left.type === 'Identifier') {
            return inspectIdentifierUses(fullAst, parent.left.name, parent.left, { parentMap, fullAst, seenCalls });
        }
        return { named: new Set(), wildcard: true };
    }

    if (parent.type === 'ArrayExpression') {
        const elementIndex = parent.elements.indexOf(current);
        const callInfo = parentMap.get(parent);
        if (
            elementIndex >= 0
            && callInfo && callInfo.node.type === 'CallExpression'
            && callInfo.node.callee.type === 'MemberExpression'
            && callInfo.node.callee.object?.name === 'Promise'
            && callInfo.node.callee.property?.name === 'all'
        ) {
            let promiseNode = callInfo.node;
            let outer = parentMap.get(promiseNode);
            if (outer && outer.node.type === 'AwaitExpression') {
                promiseNode = outer.node;
                outer = parentMap.get(promiseNode);
            }
            const arrayPattern = (outer && outer.node.type === 'VariableDeclarator' && outer.key === 'init' && outer.node.id.type === 'ArrayPattern')
                ? outer.node.id
                : (outer && outer.node.type === 'AssignmentExpression' && outer.key === 'right' && outer.node.left.type === 'ArrayPattern')
                    ? outer.node.left
                    : null;
            if (arrayPattern) {
                const targetPattern = arrayPattern.elements[elementIndex];
                if (!targetPattern) return { named: new Set(), wildcard: false };
                if (targetPattern.type === 'ObjectPattern') {
                    const keys = extractObjectPatternKeys(targetPattern);
                    return keys ? { named: keys, wildcard: false } : { named: new Set(), wildcard: true };
                }
                if (targetPattern.type === 'Identifier') {
                    return inspectIdentifierUses(fullAst, targetPattern.name, targetPattern, { parentMap, fullAst, seenCalls });
                }
            }
            if (outer && outer.node.type === 'MemberExpression' && outer.key === 'object' && !outer.node.computed && outer.node.property.name === 'then') {
                const thenCall = parentMap.get(outer.node);
                const callback = thenCall?.node?.type === 'CallExpression' ? thenCall.node.arguments[0] : null;
                if (callback && (callback.type === 'ArrowFunctionExpression' || callback.type === 'FunctionExpression') && callback.params[0]?.type === 'ArrayPattern') {
                    const targetPattern = callback.params[0].elements[elementIndex];
                    if (!targetPattern) return { named: new Set(), wildcard: false };
                    if (targetPattern.type === 'ObjectPattern') {
                        const keys = extractObjectPatternKeys(targetPattern);
                        return keys ? { named: keys, wildcard: false } : { named: new Set(), wildcard: true };
                    }
                    if (targetPattern.type === 'Identifier') {
                        return inspectIdentifierUses(callback.body, targetPattern.name, targetPattern, { parentMap, fullAst, seenCalls });
                    }
                }
            }
        }
    }

    return { named: new Set(), wildcard: true };
}

function getLoaderTargetFromFunction(fnNode, relativePath, stringBindings, urlBindings, parentMap, existingFiles) {
    if (fnNode.type === 'ArrowFunctionExpression' && fnNode.body.type === 'ImportExpression') {
        const target = resolveUrlOrPathExpr(relativePath, fnNode.body.source, stringBindings, urlBindings, existingFiles);
        return target ? { target, importNode: fnNode.body } : null;
    }
    if (!fnNode.body || fnNode.body.type !== 'BlockStatement') return null;
    const imports = [];
    walkAst(fnNode.body, node => {
        if (node.type === 'ImportExpression') imports.push(node);
    });
    if (imports.length !== 1) return null;
    const importNode = imports[0];
    const parentInfo = parentMap.get(importNode);
    if (!parentInfo) return null;
    const { node: parent, key } = parentInfo;
    const target = resolveUrlOrPathExpr(relativePath, importNode.source, stringBindings, urlBindings, existingFiles);
    if (!target) return null;

    if (parent.type === 'ReturnStatement' && key === 'argument') {
        return { target, importNode };
    }
    const promiseVars = new Set();
    if (parent.type === 'VariableDeclarator' && key === 'init' && parent.id.type === 'Identifier') {
        promiseVars.add(parent.id.name);
    } else if (parent.type === 'AssignmentExpression' && key === 'right' && parent.left.type === 'Identifier') {
        promiseVars.add(parent.left.name);
    } else {
        return null;
    }

    let grew = true;
    while (grew) {
        grew = false;
        walkAst(fnNode.body, node => {
            let lhs = null;
            let rhs = null;
            if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
                lhs = node.id.name;
                rhs = node.init;
            } else if (node.type === 'AssignmentExpression' && node.left.type === 'Identifier') {
                lhs = node.left.name;
                rhs = node.right;
            }
            if (!lhs || promiseVars.has(lhs) || !rhs) return;
            if (rhs.type === 'Identifier' && promiseVars.has(rhs.name)) {
                promiseVars.add(lhs);
                grew = true;
            } else if (
                rhs.type === 'CallExpression'
                && rhs.callee.type === 'MemberExpression'
                && !rhs.callee.computed
                && (rhs.callee.property.name === 'catch' || rhs.callee.property.name === 'finally')
                && rhs.callee.object.type === 'Identifier'
                && promiseVars.has(rhs.callee.object.name)
            ) {
                promiseVars.add(lhs);
                grew = true;
            }
        });
    }

    let returnsPromiseVar = false;
    walkAst(fnNode.body, node => {
        if (node.type === 'ReturnStatement' && node.argument?.type === 'Identifier' && promiseVars.has(node.argument.name)) {
            returnsPromiseVar = true;
        }
    });
    return returnsPromiseVar ? { target, importNode } : null;
}

function analyzeGraph({ files, isModule, isTest, buildToolContracts = new Map(), testScriptContracts = new Map() }) {
    const existingFiles = new Set(files.keys());
    const exportsByModule = new Map();
    const starReexports = new Map();
    const htmlScriptTargets = new Set();
    const usage = new Map();

    const ensureUsage = target => {
        let record = usage.get(target);
        if (!record) {
            record = { prodNamed: new Map(), prodWildcard: new Set(), testNamed: new Map(), testWildcard: new Set() };
            usage.set(target, record);
        }
        return record;
    };
    const addNamedUse = (target, name, caller, fromTest) => {
        if (!target || !name || target === caller) return;
        const record = ensureUsage(target);
        const targetMap = fromTest ? record.testNamed : record.prodNamed;
        if (!targetMap.has(name)) targetMap.set(name, new Set());
        targetMap.get(name).add(caller);
    };
    const addWildcardUse = (target, caller, fromTest) => {
        if (!target || target === caller) return;
        const record = ensureUsage(target);
        (fromTest ? record.testWildcard : record.prodWildcard).add(caller);
    };
    const recordUses = (target, uses, caller, fromTest) => {
        if (uses.wildcard) addWildcardUse(target, caller, fromTest);
        else for (const name of uses.named) addNamedUse(target, name, caller, fromTest);
    };

    for (const [target, names] of buildToolContracts) {
        if (!existingFiles.has(target)) continue;
        for (const name of names) {
            addNamedUse(target, name, '<build-tool-contract>', false);
        }
    }
    for (const [target, entries] of testScriptContracts) {
        if (!existingFiles.has(target)) continue;
        for (const { caller, name } of entries) {
            if (!existingFiles.has(caller)) continue;
            addNamedUse(target, name, caller, true);
        }
    }

    const analyzeAst = (ast, relativePath, fromTest, collectExports) => {
        if (collectExports) {
            const moduleExports = new Set();
            for (const node of ast.body) {
                if (node.type === 'ExportNamedDeclaration') {
                    if (node.declaration) {
                        const decl = node.declaration;
                        if (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') {
                            if (decl.id) moduleExports.add(decl.id.name);
                        } else if (decl.type === 'VariableDeclaration') {
                            for (const declarator of decl.declarations) {
                                collectPatternNames(declarator.id, moduleExports);
                            }
                        }
                    }
                    for (const spec of node.specifiers) {
                        const exportedName = getExportName(spec.exported);
                        if (exportedName) moduleExports.add(exportedName);
                        if (node.source) {
                            const target = resolveSpecifier(relativePath, node.source.value, existingFiles);
                            const localName = getExportName(spec.local);
                            if (target && localName) addNamedUse(target, localName, relativePath, fromTest);
                        }
                    }
                } else if (node.type === 'ExportDefaultDeclaration') {
                    moduleExports.add('default');
                } else if (node.type === 'ExportAllDeclaration') {
                    const target = resolveSpecifier(relativePath, node.source.value, existingFiles);
                    if (node.exported) {
                        const exportedName = getExportName(node.exported);
                        if (exportedName) moduleExports.add(exportedName);
                        if (target) addWildcardUse(target, relativePath, fromTest);
                    } else if (target) {
                        if (!starReexports.has(relativePath)) starReexports.set(relativePath, new Set());
                        starReexports.get(relativePath).add(target);
                    }
                }
            }
            if (isModule(relativePath)) {
                exportsByModule.set(relativePath, moduleExports);
            }
        }

        const parentMap = new Map();
        walkAst(ast, (node, parent, key) => {
            if (parent) parentMap.set(node, { node: parent, key });
        });

        for (const node of ast.body) {
            if (node.type === 'ImportDeclaration') {
                const target = resolveSpecifier(relativePath, node.source.value, existingFiles);
                if (!target) continue;
                for (const spec of node.specifiers) {
                    if (spec.type === 'ImportSpecifier') {
                        addNamedUse(target, getExportName(spec.imported), relativePath, fromTest);
                    } else if (spec.type === 'ImportDefaultSpecifier') {
                        addNamedUse(target, 'default', relativePath, fromTest);
                    } else if (spec.type === 'ImportNamespaceSpecifier') {
                        recordUses(target, inspectIdentifierUses(ast, spec.local.name, spec.local, { parentMap, fullAst: ast }), relativePath, fromTest);
                    }
                }
            }
        }

        const stringBindings = new Map();
        const urlBindings = new Map();
        for (let pass = 0; pass < 2; pass++) {
            walkAst(ast, node => {
                if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
                    const staticString = evalStaticString(node.init, stringBindings);
                    if (staticString !== null) stringBindings.set(node.id.name, staticString);
                    const resolvedUrl = resolveUrlOrPathExpr(relativePath, node.init, stringBindings, urlBindings, existingFiles);
                    if (resolvedUrl) urlBindings.set(node.id.name, resolvedUrl);
                }
            });
        }

        const loaderFunctions = new Map();
        const lazyParts = new Map();
        const handledImportNodes = new Set();

        walkAst(ast, node => {
            if (node.type === 'FunctionDeclaration' && node.id && node.params.length === 0) {
                const info = getLoaderTargetFromFunction(node, relativePath, stringBindings, urlBindings, parentMap, existingFiles);
                if (info) {
                    loaderFunctions.set(node.id.name, { target: info.target, decl: node.id });
                    handledImportNodes.add(info.importNode);
                }
            } else if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
                if ((node.init.type === 'ArrowFunctionExpression' || node.init.type === 'FunctionExpression') && node.init.params.length === 0) {
                    const info = getLoaderTargetFromFunction(node.init, relativePath, stringBindings, urlBindings, parentMap, existingFiles);
                    if (info) {
                        loaderFunctions.set(node.id.name, { target: info.target, decl: node.id });
                        handledImportNodes.add(info.importNode);
                    }
                } else if (node.init.type === 'CallExpression' && node.init.callee.type === 'Identifier') {
                    const calleeName = node.init.callee.name;
                    if (calleeName === 'createDeferredModule' && node.init.arguments.length >= 1) {
                        const target = resolveUrlOrPathExpr(relativePath, node.init.arguments[0], stringBindings, urlBindings, existingFiles);
                        if (target) loaderFunctions.set(node.id.name, { target, decl: node.id });
                    } else if (calleeName === 'createLazyPart' && node.init.arguments.length >= 1) {
                        const arg0 = node.init.arguments[0];
                        if (arg0.type === 'ArrowFunctionExpression' || arg0.type === 'FunctionExpression') {
                            const info = getLoaderTargetFromFunction(arg0, relativePath, stringBindings, urlBindings, parentMap, existingFiles);
                            if (info) {
                                const declParent = parentMap.get(node)?.node;
                                const isExported = declParent ? parentMap.get(declParent)?.node?.type === 'ExportNamedDeclaration' : false;
                                lazyParts.set(node.id.name, { target: info.target, decl: node.id, isExported });
                                handledImportNodes.add(info.importNode);
                            }
                        }
                    }
                }
            } else if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
                const calleeName = node.callee.name;
                if (calleeName === 'createLazyController' && node.arguments.length >= 2) {
                    const target = resolveUrlOrPathExpr(relativePath, node.arguments[0], stringBindings, urlBindings, existingFiles);
                    if (target) {
                        const callback = node.arguments[1];
                        if (callback && (callback.type === 'ArrowFunctionExpression' || callback.type === 'FunctionExpression')) {
                            recordUses(target, inspectCallbackParam(callback, parentMap, ast), relativePath, fromTest);
                        } else {
                            addWildcardUse(target, relativePath, fromTest);
                        }
                    }
                } else if (calleeName === 'lazyRouter' && node.arguments.length >= 1) {
                    const arg0 = node.arguments[0];
                    if (arg0.type === 'ArrowFunctionExpression' || arg0.type === 'FunctionExpression') {
                        const info = getLoaderTargetFromFunction(arg0, relativePath, stringBindings, urlBindings, parentMap, existingFiles);
                        if (info) {
                            addNamedUse(info.target, 'router', relativePath, fromTest);
                            handledImportNodes.add(info.importNode);
                        }
                    }
                } else if (calleeName === 'importWelcomeModule' && node.arguments.length >= 1) {
                    const arg0 = node.arguments[0];
                    if (arg0.type === 'ArrowFunctionExpression' || arg0.type === 'FunctionExpression') {
                        const info = getLoaderTargetFromFunction(arg0, relativePath, stringBindings, urlBindings, parentMap, existingFiles);
                        if (info) {
                            recordUses(info.target, inspectLoadedModuleExpression(node, parentMap, ast), relativePath, fromTest);
                            handledImportNodes.add(info.importNode);
                        }
                    }
                }
            }
        });

        walkAst(ast, node => {
            if (node.type === 'ImportExpression' && !handledImportNodes.has(node)) {
                const target = resolveUrlOrPathExpr(relativePath, node.source, stringBindings, urlBindings, existingFiles);
                if (target) {
                    recordUses(target, inspectLoadedModuleExpression(node, parentMap, ast), relativePath, fromTest);
                } else if (fromTest) {
                    const targets = resolveDynamicFolderTargets(relativePath, node.source, existingFiles);
                    if (targets.length > 0) {
                        const uses = inspectLoadedModuleExpression(node, parentMap, ast);
                        for (const folderTarget of targets) {
                            recordUses(folderTarget, uses, relativePath, true);
                        }
                    }
                }
            }
        });

        for (const [loaderName, { target, decl }] of loaderFunctions) {
            let escaped = false;
            walkAst(ast, (node, parent, key) => {
                if (node.type !== 'Identifier' || node.name !== loaderName || node === decl) return;
                if (parent && parent.type === 'MemberExpression' && key === 'property' && !parent.computed) return;
                if (parent && parent.type === 'Property' && key === 'key' && !parent.computed) return;
                if (parent && parent.type === 'ExportSpecifier' && key === 'local') {
                    escaped = true;
                    return;
                }
                if (parent && parent.type === 'CallExpression' && key === 'callee') {
                    recordUses(target, inspectLoadedModuleExpression(parent, parentMap, ast), relativePath, fromTest);
                    return;
                }
                escaped = true;
            });
            if (escaped) addWildcardUse(target, relativePath, fromTest);
        }

        for (const [partName, { target, decl, isExported }] of lazyParts) {
            let escaped = isExported;
            walkAst(ast, (node, parent, key) => {
                if (node.type !== 'Identifier' || node.name !== partName || node === decl) return;
                if (parent && parent.type === 'MemberExpression' && key === 'property' && !parent.computed) return;
                if (parent && parent.type === 'Property' && key === 'key' && !parent.computed) return;
                if (parent && parent.type === 'ExportSpecifier' && key === 'local') {
                    escaped = true;
                    return;
                }
                if (parent && parent.type === 'MemberExpression' && key === 'object' && !parent.computed && parent.property.type === 'Identifier') {
                    if (parent.property.name === 'load') {
                        const callInfo = parentMap.get(parent);
                        if (callInfo && callInfo.node.type === 'CallExpression' && callInfo.key === 'callee') {
                            recordUses(target, inspectLoadedModuleExpression(callInfo.node, parentMap, ast), relativePath, fromTest);
                            return;
                        }
                    } else if (parent.property.name === 'loaded') {
                        recordUses(target, inspectLoadedModuleExpression(parent, parentMap, ast), relativePath, fromTest);
                        return;
                    }
                }
                escaped = true;
            });
            if (escaped) addWildcardUse(target, relativePath, fromTest);
        }

        // Tests spawn child processes via template-literal ESM scripts, so substitute resolved paths and parse those too.
        if (fromTest && collectExports) {
            walkAst(ast, node => {
                if (node.type !== 'TemplateLiteral' || node.expressions.length === 0) return;
                const rawJoined = node.quasis.map(q => q.value.cooked ?? q.value.raw).join('');
                if (!/\bimport\b/.test(rawJoined)) return;
                let resolvedAny = false;
                let reconstructed = '';
                for (let index = 0; index < node.quasis.length; index++) {
                    reconstructed += node.quasis[index].value.cooked ?? node.quasis[index].value.raw;
                    if (index < node.expressions.length) {
                        const resolved = resolveUrlOrPathExpr(relativePath, node.expressions[index], stringBindings, urlBindings, existingFiles);
                        if (resolved) {
                            resolvedAny = true;
                            reconstructed += JSON.stringify(resolved);
                        } else {
                            reconstructed += '"__placeholder__"';
                        }
                    }
                }
                if (resolvedAny) {
                    const subAst = tryParseSource(reconstructed);
                    if (subAst) analyzeAst(subAst, relativePath, true, false);
                }
            });
        }
    };

    for (const [relativePath, text] of files) {
        const fromTest = isTest(relativePath);
        if (EXTENSION_MANIFEST.test(relativePath)) {
            const manifest = JSON.parse(text);
            if (typeof manifest.js === 'string') {
                const entry = resolveSpecifier(relativePath, `./${manifest.js}`, existingFiles);
                if (entry) {
                    if (manifest.hooks && typeof manifest.hooks === 'object') {
                        for (const hookName of Object.values(manifest.hooks)) {
                            if (typeof hookName === 'string') addNamedUse(entry, hookName, relativePath, false);
                        }
                    }
                    if (typeof manifest.generate_interceptor === 'string') {
                        addNamedUse(entry, manifest.generate_interceptor, relativePath, false);
                    }
                }
            }
            continue;
        }
        if (relativePath.endsWith('.html')) {
            for (const match of text.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)) {
                const target = resolveSpecifier(relativePath, `./${match[1].replace(/^\/+/, '')}`, existingFiles);
                if (target) htmlScriptTargets.add(target);
            }
            for (const match of text.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
                const inlineCode = match[1].trim();
                if (inlineCode && /\bimport\b/.test(inlineCode)) {
                    const inlineAst = tryParseSource(inlineCode);
                    if (inlineAst) analyzeAst(inlineAst, relativePath, fromTest, false);
                }
            }
            continue;
        }
        const ast = parseSource(text);
        analyzeAst(ast, relativePath, fromTest, true);
    }

    let changed = true;
    while (changed) {
        changed = false;
        for (const [barrel, targets] of starReexports) {
            const record = usage.get(barrel);
            if (!record) continue;
            for (const target of targets) {
                const targetRecord = ensureUsage(target);
                for (const caller of record.prodWildcard) {
                    if (!targetRecord.prodWildcard.has(caller)) {
                        targetRecord.prodWildcard.add(caller);
                        changed = true;
                    }
                }
                for (const caller of record.testWildcard) {
                    if (!targetRecord.testWildcard.has(caller)) {
                        targetRecord.testWildcard.add(caller);
                        changed = true;
                    }
                }
                for (const [name, callers] of record.prodNamed) {
                    if (name === 'default') continue;
                    if (!targetRecord.prodNamed.has(name)) targetRecord.prodNamed.set(name, new Set());
                    for (const caller of callers) {
                        if (!targetRecord.prodNamed.get(name).has(caller)) {
                            targetRecord.prodNamed.get(name).add(caller);
                            changed = true;
                        }
                    }
                }
                for (const [name, callers] of record.testNamed) {
                    if (name === 'default') continue;
                    if (!targetRecord.testNamed.has(name)) targetRecord.testNamed.set(name, new Set());
                    for (const caller of callers) {
                        if (!targetRecord.testNamed.get(name).has(caller)) {
                            targetRecord.testNamed.get(name).add(caller);
                            changed = true;
                        }
                    }
                }
            }
        }
    }

    const totallyUnused = [];
    const testsOnly = [];
    for (const [file, names] of [...exportsByModule.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        const record = usage.get(file);
        for (const name of [...names].sort()) {
            const hasProd = Boolean(record && (record.prodWildcard.size > 0 || (record.prodNamed.get(name)?.size ?? 0) > 0));
            const hasTest = Boolean(record && (record.testWildcard.size > 0 || (record.testNamed.get(name)?.size ?? 0) > 0));
            if (!hasProd && !hasTest) {
                totallyUnused.push({ file, name });
            } else if (!hasProd && hasTest) {
                testsOnly.push({
                    file,
                    name,
                    callers: record.testNamed.get(name) ? [...record.testNamed.get(name)].sort() : [...record.testWildcard].sort(),
                });
            }
        }
    }

    return { exportsByModule, htmlScriptTargets, testsOnly, totallyUnused, usage };
}

function scanRepository(root = repoRoot) {
    const isSource = relativePath => CALLER_EXTENSIONS.test(relativePath) || EXTENSION_MANIFEST.test(relativePath);
    const callerFiles = [
        ...listRootFiles(relativePath => CALLER_EXTENSIONS.test(relativePath), root),
        ...CALLER_ROOTS.flatMap(callerRoot => listFiles(callerRoot, isSource, [], root)),
        ...listFiles(ANDROID_ROOT, relativePath => ANDROID_CALLER_EXTENSIONS.test(relativePath), [], root),
    ];
    const files = new Map();
    for (const relativePath of callerFiles) {
        files.set(relativePath, fs.readFileSync(path.join(root, relativePath), 'utf8'));
    }
    return {
        callerFiles: new Set(callerFiles),
        ...analyzeGraph({
            files,
            isModule: isSillyBunnyModule,
            isTest: isTestCaller,
            buildToolContracts: BUILD_TOOL_EXPORT_CONTRACTS,
            testScriptContracts: TEST_SCRIPT_EXPORT_CONTRACTS,
        }),
    };
}

const scan = scanRepository();

describe('exports of SillyBunny modules', () => {
    test('every exported name has a resolved AST caller in another file', () => {
        const failures = scan.totallyUnused.map(({ file, name }) => (
            `${file} exports \`${name}\`, and no other file imports it. Remove \`export\`, or delete the code when nothing in the file uses it.`
        ));
        expect(failures).toEqual([]);
    });

    test('exports used only by tests stay within the ratchet ceiling', () => {
        // CLI scripts have no production importer, so test callers are their only callers and do not count toward the tests-only ratchet.
        const ratchetedTestsOnly = scan.testsOnly.filter(({ file }) => !file.startsWith('scripts/'));
        const failure = ratchetedTestsOnly.length > MAX_TESTS_ONLY_EXPORTS
            ? `Found ${ratchetedTestsOnly.length} tests-only exports and the ratchet ceiling is ${MAX_TESTS_ONLY_EXPORTS}. `
              + 'Avoid exporting internal helpers solely for unit tests, or lower MAX_TESTS_ONLY_EXPORTS when test-only exports shrink.\n'
              + ratchetedTestsOnly.slice(0, 20).map(({ file, name, callers }) => `  ${file} :: ${name} (${callers[0]})`).join('\n')
            : '';
        expect(failure).toBe('');
    });

    test('AST export extraction handles declarations, destructuring, defaults, re-exports and comments', () => {
        const text = [
            'const alpha = 1;',
            'const beta = 2;',
            'const delta = 3;',
            'const obj = {};',
            'const arr = [];',
            'export {',
            '    alpha, // why alpha stays',
            '    /* a block',
            '       comment, with a comma */ beta as gamma,',
            '    delta,',
            '};',
            'export const epsilon = 1;',
            'export const { zeta, eta: theta = 2, ...iota } = obj;',
            'export const [kappa, [lambda], ...mu] = arr;',
            'export default function fallback() {}',
            'export { nu as xi } from \'./other.js\';',
            'export * as ns from \'./ns.js\';',
        ].join('\n');

        expect([...extractExportedNames(text)].sort()).toEqual([
            'alpha',
            'default',
            'delta',
            'epsilon',
            'gamma',
            'iota',
            'kappa',
            'lambda',
            'mu',
            'ns',
            'theta',
            'xi',
            'zeta',
        ]);
    });

    test('AST resolution ignores comments, tracks prod vs test callers, and handles re-exports, namespaces and dynamic loaders', () => {
        const result = analyzeGraph({
            files: new Map([
                ['public/scripts/sillybunny-mod.js', [
                    'export const prodUsed = 1;',
                    'export const testOnly = 2;',
                    'export const commentMentionedOnly = 3;',
                    'export const nsStatic = 4;',
                    'export const nsUnused = 5;',
                    'export const deferredUsed = 6;',
                    'export const lazyUsed = 7;',
                    'export default function main() {}',
                ].join('\n')],
                ['public/scripts/sillybunny-barrel.js', 'export * from \'./sillybunny-mod.js\';\n'],
                ['public/scripts/sillybunny-dynamic-ns.js', 'export const a = 1;\nexport const b = 2;\n'],
                ['public/script.js', [
                    'import { prodUsed } from \'./scripts/sillybunny-barrel.js\';',
                    'import main from \'./scripts/sillybunny-mod.js\';',
                    'import * as modNs from \'./scripts/sillybunny-mod.js\';',
                    'import * as dynNs from \'./scripts/sillybunny-dynamic-ns.js\';',
                    '// commentMentionedOnly and nsUnused in a comment do not count as callers.',
                    'const loadMod = createDeferredModule(new URL(\'./scripts/sillybunny-mod.js\', import.meta.url));',
                    'const ctrl = createLazyController(new URL(\'./scripts/sillybunny-mod.js\', import.meta.url), ({ lazyUsed }) => lazyUsed);',
                    'export async function run() {',
                    '    const { deferredUsed } = await loadMod();',
                    '    return [main, prodUsed, modNs.nsStatic, Object.keys(dynNs), deferredUsed, ctrl];',
                    '}',
                ].join('\n')],
                ['tests/mod.test.js', 'import { testOnly } from \'../public/scripts/sillybunny-mod.js\';\nconsole.log(testOnly);\n'],
            ]),
            isModule: isSillyBunnyModule,
            isTest: isTestCaller,
        });

        expect(result.totallyUnused).toEqual([
            { file: 'public/scripts/sillybunny-mod.js', name: 'commentMentionedOnly' },
            { file: 'public/scripts/sillybunny-mod.js', name: 'nsUnused' },
        ]);
        expect(result.testsOnly).toEqual([
            { file: 'public/scripts/sillybunny-mod.js', name: 'testOnly', callers: ['tests/mod.test.js'] },
        ]);
    });

    test('AST resolution handles promise variables, logical escapes, Promise.all assignments, and createLazyPart', () => {
        const result = analyzeGraph({
            files: new Map([
                ['public/scripts/sillybunny-promise.js', 'export const fromThen = 1;\nexport const fromCatch = 2;\nexport const fromAwait = 3;\nexport const unusedPromiseExport = 4;\n'],
                ['public/scripts/sillybunny-and.js', 'export const kept = 1;\nexport const dead = 2;\n'],
                ['public/scripts/sillybunny-or.js', 'export const a = 1;\nexport const b = 2;\n'],
                ['public/scripts/sillybunny-nullish.js', 'export const c = 1;\nexport const d = 2;\n'],
                ['public/scripts/sillybunny-assign-all.js', 'export const usedAssign = 1;\nexport const deadAssign = 2;\n'],
                ['public/scripts/sillybunny-lazy-part.js', 'export const fromLoad = 1;\nexport const fromLoaded = 2;\nexport const deadPart = 3;\n'],
                ['public/script.js', [
                    'import * as andNs from \'./scripts/sillybunny-and.js\';',
                    'import * as orNs from \'./scripts/sillybunny-or.js\';',
                    'import * as nullishNs from \'./scripts/sillybunny-nullish.js\';',
                    'const part = createLazyPart(() => import(\'./scripts/sillybunny-lazy-part.js\'));',
                    'export async function run(fallback) {',
                    '    const p = import(\'./scripts/sillybunny-promise.js\');',
                    '    p.then(({ fromThen }) => fromThen);',
                    '    p.catch(() => ({})).then(({ fromCatch }) => fromCatch);',
                    '    p.finally(() => {});',
                    '    const { fromAwait } = await p;',
                    '    let assignMod;',
                    '    let other;',
                    '    [assignMod, other] = await Promise.all([import(\'./scripts/sillybunny-assign-all.js\'), Promise.resolve(1)]);',
                    '    if (part.loaded) { part.loaded.fromLoaded; }',
                    '    await part.load().then(({ fromLoad }) => fromLoad);',
                    '    return [andNs && andNs.kept, orNs || fallback, nullishNs ?? fallback, fromAwait, assignMod.usedAssign, other];',
                    '}',
                ].join('\n')],
            ]),
            isModule: isSillyBunnyModule,
            isTest: isTestCaller,
        });

        expect(result.totallyUnused).toEqual([
            { file: 'public/scripts/sillybunny-and.js', name: 'dead' },
            { file: 'public/scripts/sillybunny-assign-all.js', name: 'deadAssign' },
            { file: 'public/scripts/sillybunny-lazy-part.js', name: 'deadPart' },
            { file: 'public/scripts/sillybunny-promise.js', name: 'unusedPromiseExport' },
        ]);
        expect(result.usage.get('public/scripts/sillybunny-promise.js')?.prodNamed.has('then')).toBe(false);
        expect(result.usage.get('public/scripts/sillybunny-or.js')?.prodWildcard.has('public/script.js')).toBe(true);
        expect(result.usage.get('public/scripts/sillybunny-nullish.js')?.prodWildcard.has('public/script.js')).toBe(true);
        expect(result.usage.get('public/scripts/sillybunny-and.js')?.prodWildcard.size).toBe(0);
    });

    test('the scan covers expanded SillyBunny modules, root and public callers, and excludes upstream and vendored files', () => {
        for (const inScope of [
            'src/sillybunny-managed-content.js',
            'src/conversation-schema.js',
            'src/chat-io-fastpath.js',
            'src/middleware/launchToken.js',
            `${IN_CHAT_AGENTS_FOLDER}agent-store.js`,
            'public/scripts/mobile-shell-lifecycle/index.js',
            'public/scripts/chat-render-lifecycle/index.js',
            'public/scripts/generation-lifecycle/index.js',
            'public/scripts/prompt-manager-lifecycle/index.js',
            'public/scripts/topbar-extension-slot/index.js',
            'public/scripts/extension-boot-lifecycle/index.js',
            'public/scripts/deferred-module.js',
            'public/scripts/viewport-coordinator.js',
            'public/scripts/group-turn-routing.js',
            'public/scripts/openai-preset-utils.js',
            'public/scripts/chat-save-guard.js',
            'public/scripts/prompt-manager-order.js',
        ]) {
            expect(scan.exportsByModule.has(inScope)).toBe(true);
        }

        for (const outOfScope of [
            'public/script.js',
            'public/scripts/world-info.js',
            'public/scripts/tokenizers.js',
            'public/scripts/extensions/quick-image-gen/index.js',
            'public/scripts/extensions/third-party/BunnyPresetTools/content.js',
        ]) {
            expect(scan.exportsByModule.has(outOfScope)).toBe(false);
        }

        expect(scan.callerFiles.has('server.js')).toBe(true);
        expect(scan.callerFiles.has('public/script.js')).toBe(true);
        expect(scan.callerFiles.has('public/sw.js')).toBe(true);
        expect(scan.usage.get('src/node-compile-cache.js')?.prodNamed.get('enableNodeCompileCache')?.has('src/util.js')).toBe(true);
        expect(scan.usage.get('public/scripts/prompt-manager-order.js')?.prodNamed.get('reorderPromptOrder')?.has('public/scripts/extensions/third-party/BunnyPresetTools/sectionOrder.js')).toBe(true);
        expect(scan.htmlScriptTargets.has('public/script.js')).toBe(true);
        expect(scan.usage.get('scripts/seed-release-assets.js')?.testNamed.get('parseSeedReleaseAssetsArgs')?.has('tests/support/helpers/release-tarball-fixtures.js')).toBe(true);
        for (const folder of ['coverage', 'playwright-report', 'test-results']) {
            expect(SKIPPED_FOLDERS.has(folder)).toBe(true);
        }
    });

    test('scripts exports need a caller, and their test callers do not use the ratchet', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-unused-exports-scripts-'));
        const write = (relativePath, text) => {
            fs.mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
            fs.writeFileSync(path.join(root, relativePath), text);
        };
        try {
            write('scripts/x.js', 'export const unused = 1;\n');
            write('scripts/only-tested.mjs', 'export const testOnly = 1;\n');
            write('scripts/art/test/caller.test.js', 'import { testOnly } from \'../../only-tested.mjs\';\nvoid testOnly;\n');

            const fixtureScan = scanRepository(root);
            const ratchetedTestsOnly = fixtureScan.testsOnly.filter(({ file }) => !file.startsWith('scripts/'));

            expect(fixtureScan.exportsByModule.has('scripts/x.js')).toBe(true);
            expect(fixtureScan.totallyUnused).toEqual([{ file: 'scripts/x.js', name: 'unused' }]);
            expect(fixtureScan.testsOnly).toEqual([
                { file: 'scripts/only-tested.mjs', name: 'testOnly', callers: ['scripts/art/test/caller.test.js'] },
            ]);
            expect(ratchetedTestsOnly).toEqual([]);
            expect(isTestCaller('scripts/art/test/caller.test.js')).toBe(true);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('a vendored extension counts as a caller of the modules that it imports', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-unused-exports-'));
        const write = (relativePath, text) => {
            fs.mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
            fs.writeFileSync(path.join(root, relativePath), text);
        };
        try {
            write('public/scripts/sillybunny-menus.js', 'export function openActionMenu() {}\nexport function createButtonRow() {}\nexport function neverCalled() {}\n');
            write('public/scripts/extensions/guided-generations/index.js', 'import { openActionMenu } from \'../../sillybunny-menus.js\';\nopenActionMenu();\n');
            write('public/scripts/extensions/input-history/index.js', 'import { createButtonRow } from \'../../sillybunny-menus.js\';\ncreateButtonRow();\n');
            write('public/lib/vendor.js', 'import { neverCalled } from \'../scripts/sillybunny-menus.js\';\nneverCalled();\n');

            const fixtureScan = scanRepository(root);

            expect(fixtureScan.exportsByModule.has('public/scripts/extensions/guided-generations/index.js')).toBe(false);
            expect(fixtureScan.callerFiles.has('public/lib/vendor.js')).toBe(false);
            expect(fixtureScan.totallyUnused).toEqual([
                { file: 'public/scripts/sillybunny-menus.js', name: 'neverCalled' },
            ]);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
