import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { prepareEnvironment } from '../../support/util/hostile-file-names-harness.js';
import { ROUTE_TABLE } from '../../support/util/hostile-file-names-routes.js';
import { USER_ROUTE_ROWS } from '../../support/util/hostile-file-names-users-routes.js';

// The real module loads the transformers library when it is imported, and this test sends no request.
jest.unstable_mockModule('../../../src/vectors/embedding.js', () => ({
    getTransformersVector: async () => [0.5, 0.5],
    getTransformersBatchVector: async texts => texts.map(() => [0.5, 0.5]),
}));

/*
 * Every route that setupPrivateEndpoints() mounts must have a row in ROUTE_TABLE (tests/support/util/hostile-file-names-routes.js),
 * or an entry in one of the two lists below. A new route fails this test until its author decides which one it is, so
 * that a route that joins a client-given name to a path cannot arrive without a hostile-name row.
 * A key is 'METHOD /full/path', or '/prefix/*' for every route under a prefix. The lists are reviewed claims, not detected
 * facts: this test cannot see which routes read a name.
 *
 * What this cannot see: routes that a plugin mounts, and routes mounted outside setupPrivateEndpoints().
 */

/** Routes that never join a client-given name to a path. The value says why. */
const NO_NAME_INPUT = {
    '/api/resumable-generations/*': 'generation ids are keys of an in-memory table',
    '/api/openai/*': 'forwards to a provider',
    '/api/google/*': 'forwards to a provider',
    '/api/anthropic/*': 'forwards to a provider',
    '/api/tokenizers/*': 'counts tokens of a text',
    '/api/novelai/*': 'forwards to a provider',
    '/api/horde/*': 'forwards to a provider',
    '/api/translate/*': 'forwards to a provider',
    '/api/extra/classify/*': 'classifies a text',
    '/api/extra/caption/*': 'captions an image sent in the request',
    '/api/search/*': 'forwards to a provider',
    '/api/backends/text-completions/*': 'forwards to a backend',
    '/api/openrouter/*': 'forwards to a provider',
    '/api/nanogpt/*': 'forwards to a provider',
    '/api/backends/kobold/*': 'forwards to a backend',
    '/api/backends/chat-completions/*': 'forwards to a provider',
    '/api/speech/*': 'forwards to a provider',
    '/api/azure/*': 'forwards to a provider',
    '/api/volcengine/*': 'forwards to a provider',
    '/api/minimax/*': 'forwards to a provider',
    '/api/secrets/*': 'secret keys are entries of the secrets file, not paths',
    '/api/stats/*': 'statistics are entries of one stats file',
    '/api/content/*': 'an item is looked up in the content index; its file name comes from the index',

    'POST /api/images/folders': 'lists folders',
    'POST /api/avatars/get': 'lists avatars',
    'POST /api/presets/restore': 'the name is compared with the list of default presets',
    'POST /api/presets/restore-defaults': 'restores by API id',
    'POST /api/presets/defaults': 'reads by API id',
    'GET /api/extensions/discover': 'lists extensions',
    'POST /api/assets/get': 'lists assets',
    'POST /api/files/sanitize-filename': 'returns the cleaned name and touches no file',
    'POST /api/files/list': 'lists files by fixed category and does not accept a client filename',
    'POST /api/characters/all': 'lists characters',
    'POST /api/chats/archive/inventory': 'lists chats; the cursor is a random token',
    'POST /api/chats/archive/release': 'releases a random token',
    'POST /api/chats/group/import': 'the stored name comes from the clock, not from the upload',
    'POST /api/chats/recent': 'reads the folder listings',
    'POST /api/groups/all': 'lists groups',
    'POST /api/worldinfo/list': 'lists lorebooks',
    'POST /api/worldinfo/export': 'takes the lorebook data, not a name',
    'POST /api/backgrounds/all': 'lists backgrounds',
    'POST /api/backgrounds/folders': 'lists folders',
    'POST /api/settings/save': 'writes the one settings file',
    'POST /api/settings/get': 'reads the one settings file',
    'POST /api/settings/get-snapshots': 'lists snapshots',
    'POST /api/settings/make-snapshot': 'names the snapshot itself',
    'POST /api/backups/chat/get': 'lists chat backups',
    'POST /api/data-maid/report': 'scans the user folder',
    'POST /api/data-maid/finalize': 'works on a report token',
    'POST /api/vector/purge-all': 'removes the store of each fixed source name',
    'POST /api/image-metadata/all': 'reads the metadata file',
    'POST /api/image-metadata/cleanup': 'works on the metadata file',
    'POST /api/image-metadata/folders/get': 'folders are entries of the metadata file',
    'POST /api/image-metadata/folders/create': 'folders are entries of the metadata file',
    'POST /api/image-metadata/folders/set-thumbnails': 'folders are entries of the metadata file',
    'POST /api/image-metadata/folders/update': 'folders are entries of the metadata file',
    'POST /api/image-metadata/folders/delete': 'folders are entries of the metadata file',
    'POST /api/image-metadata/folders/assign': 'folders are entries of the metadata file',
    'POST /api/image-metadata/folders/unassign': 'folders are entries of the metadata file',
    'POST /api/in-chat-agents/groups/list': 'lists groups',

    'POST /api/sillybunny-conversation/list': 'lists conversations',
    'POST /api/sillybunny-conversation/characters/get': 'reads the one characters file',
    'POST /api/sillybunny-conversation/folders/get': 'reads the one folders file',
    'POST /api/sillybunny-conversation/migration/status': 'reports the migration of the user',
    'GET /api/sillybunny/managed-content/status': 'reports the items of the manifest',
    'POST /api/sillybunny/notifications/open': 'lists the notifications of the account',
    'POST /api/sillybunny/notifications/dismiss': 'compares ids with a list in memory',

    'POST /api/users/get': 'lists accounts',
    'POST /api/users/logout': 'ends the session',
    'GET /api/users/me': 'reads the account of the session',
    'POST /api/users/reset-settings': 'removes the settings file of the session account after a password check',
    'POST /api/users/reset-step1': 'prints a code for the session account',
    'POST /api/users/reset-step2': 'checks a code for the session account',
    'POST /api/users/import-sillytavern/folder': 'an admin names a server folder to import from, on purpose; tests/unit/server/users-import-guards.test.js',
    'POST /api/users/import-sillytavern/extensions': 'an admin names a server folder to sync extensions from, on purpose; tests/unit/server/users-import-guards.test.js',
    'POST /api/users/import-sillytavern/zip': 'entry names of the uploaded archive; tests/unit/data/users-backup-zip-failures.test.js',

    'POST /api/server-admin/install-type': 'reports the install',
    'POST /api/server-admin/status': 'reports the install',
    'POST /api/server-admin/security-risks': 'reports settings',
    'POST /api/server-admin/available-update': 'a git operation on the install',
    'POST /api/server-admin/config/get': 'reads the config file',
    'POST /api/server-admin/config/save': 'writes the config file',
    'POST /api/server-admin/config/chat-completions/get': 'reads the config file',
    'POST /api/server-admin/config/chat-completions/save': 'writes the config file',
    'POST /api/server-admin/config/thumbnail-settings/get': 'reads the config file',
    'POST /api/server-admin/config/thumbnail-settings/save': 'writes the config file',
    'POST /api/server-admin/thumbnails/clear-cache': 'clears the whole cache',
    'POST /api/server-admin/logs': 'reads the log buffer',
    'GET /api/server-admin/server-plugins/capabilities': 'reports capabilities',
    'POST /api/server-admin/restart': 'restarts the server',
    'POST /api/server-admin/update': 'a git operation on the install',
    'POST /api/server-admin/branches': 'a git operation on the install',
    'POST /api/server-admin/switch-branch': 'names a git branch, not a path',

    '/api/sd/openai/*': 'forwards to a provider',
    '/api/sd/xai/*': 'forwards to a provider',
    '/api/sd/google/*': 'forwards to a provider',
    '/api/sd/comfyrunpod/*': 'forwards to a provider',
    '/api/sd/together/*': 'forwards to a provider',
    '/api/sd/sdcpp/*': 'forwards to a backend',
    '/api/sd/drawthings/*': 'forwards to a backend',
    '/api/sd/pollinations/*': 'forwards to a provider',
    '/api/sd/stability/*': 'forwards to a provider',
    '/api/sd/huggingface/*': 'forwards to a provider',
    '/api/sd/chutes/*': 'forwards to a provider',
    '/api/sd/electronhub/*': 'forwards to a provider',
    '/api/sd/nanogpt/*': 'forwards to a provider',
    '/api/sd/bfl/*': 'forwards to a provider',
    '/api/sd/falai/*': 'forwards to a provider',
    '/api/sd/aimlapi/*': 'forwards to a provider',
    '/api/sd/zai/*': 'forwards to a provider',
    '/api/sd/workersai/*': 'forwards to a provider',
    'POST /api/sd/ping': 'forwards to a backend',
    'POST /api/sd/upscalers': 'forwards to a backend',
    'POST /api/sd/vaes': 'forwards to a backend',
    'POST /api/sd/samplers': 'forwards to a backend',
    'POST /api/sd/schedulers': 'forwards to a backend',
    'POST /api/sd/models': 'forwards to a backend',
    'POST /api/sd/get-model': 'forwards to a backend',
    'POST /api/sd/set-model': 'forwards to a backend',
    'POST /api/sd/generate': 'forwards to a backend',
    'POST /api/sd/sd-next/upscalers': 'forwards to a backend',
    'POST /api/sd/comfy/ping': 'forwards to a backend',
    'POST /api/sd/comfy/samplers': 'forwards to a backend',
    'POST /api/sd/comfy/models': 'forwards to a backend',
    'POST /api/sd/comfy/schedulers': 'forwards to a backend',
    'POST /api/sd/comfy/vaes': 'forwards to a backend',
    'POST /api/sd/comfy/workflows': 'lists workflows',
    'POST /api/sd/comfy/generate': 'sends the workflow text of the request to the backend',
    'POST /api/sd/custom-openai/models': 'forwards to a provider',
    'POST /api/sd/custom-openai/generate': 'forwards to a provider',
    'POST /api/sd/minimax/generate': 'forwards to a provider',
    'POST /api/provider-request/send': 'forwards a provider request using validated provider URLs',
};

/** Routes that take a name or an id and have no hostile-name row yet, or that nobody has reviewed for one. */
const NOT_COVERED_YET = {};

const routeFilePath = relative => fileURLToPath(new URL(relative, import.meta.url));

/**
 * Splits the optional parameter of a route path, so that '/list/:folder?' covers both '/list' and '/list/:folder'.
 * @param {string} path Route path
 * @returns {string[]} The spellings of the path
 */
function expandOptionalSegment(path) {
    const match = path.match(/^(.*)\/:[\w-]+\?$/);
    return match ? [match[1], path.slice(0, -1)] : [path];
}

const normalizePath = path => path.length > 1 ? path.replace(/\/+$/, '') : path;

/**
 * Lists METHOD and path of every route of an Express router, nested routers included.
 * @param {import('express').Router} router Router to walk
 * @param {string} prefix Path of the router
 * @returns {string[]} Keys of the form 'METHOD /path'
 */
function listRoutes(router, prefix) {
    const keys = [];
    for (const layer of router.stack) {
        if (layer.route) {
            for (const method of Object.keys(layer.route.methods)) {
                for (const path of expandOptionalSegment(layer.route.path)) {
                    keys.push(`${method.toUpperCase()} ${normalizePath(prefix + path)}`);
                }
            }
        } else if (layer.handle?.stack) {
            // A nested router is mounted at a fixed prefix; any other kind of mount cannot be read here.
            const match = layer.regexp.source.match(/^\^((?:\\\/[\w.-]+)*)\\\/\?\(\?=\\\/\|\$\)$/);
            if (!match) {
                throw new Error(`Cannot read the path of a nested router under ${prefix}: ${layer.regexp.source}`);
            }
            keys.push(...listRoutes(layer.handle, prefix + match[1].replaceAll('\\/', '/')));
        }
    }
    return keys;
}

const isListed = (list, key) => Object.keys(list).some((entry) => {
    if (!entry.endsWith('/*')) {
        return entry === key;
    }
    const routePath = key.split(' ')[1];
    return routePath === entry.slice(0, -2) || routePath.startsWith(entry.slice(0, -1));
});

describe('routes and the hostile file name table', () => {
    let environment;
    /** @type {string[]} */
    let routes = [];

    beforeAll(async () => {
        environment = prepareEnvironment();
        const { setupPrivateEndpoints } = await import('../../../src/server-startup.js');
        const mounts = [];
        setupPrivateEndpoints(/** @type {any} */ ({ use: (...args) => mounts.push(args) }));

        // A lazy router hides its module behind a closure, so the module paths come from the mount lines.
        const startupSource = fs.readFileSync(routeFilePath('../../../src/server-startup.js'), 'utf8');
        const lazyModules = [...startupSource.matchAll(/lazyRouter\(\(\) => import\('([^']+)'\)\)/g)].map(match => match[1]);
        const lazyMounts = mounts.filter(([, handler]) => handler?.name === 'lazyRouterHandler');
        if (lazyMounts.length !== lazyModules.length) {
            throw new Error('A lazy mount in server-startup.js is not written as lazyRouter(() => import(...))');
        }

        let lazyIndex = 0;
        for (const [mountPath, handler] of mounts) {
            if (typeof mountPath !== 'string' || mountPath === '/') {
                continue;
            }
            const router = handler.name === 'lazyRouterHandler'
                ? (await import(new URL(lazyModules[lazyIndex++], new URL('../../../src/', import.meta.url)).href)).router
                : handler;
            routes.push(...listRoutes(router, mountPath));
        }
    }, 120_000);

    afterAll(() => {
        environment?.restore();
    });

    test('every route has a row in the table or a reviewed entry', () => {
        const tableKeys = new Set([...ROUTE_TABLE.map(row => `${row.method} ${normalizePath(row.mount + row.path)}`), ...USER_ROUTE_ROWS.map(row => `${row.method} ${row.path}`)]);

        const unreviewed = routes.filter(key => !tableKeys.has(key) && !isListed(NO_NAME_INPUT, key) && !isListed(NOT_COVERED_YET, key));

        expect(routes.length).toBeGreaterThan(300);
        expect(unreviewed).toEqual([]);
    });

    test('no entry names a route that is gone or that the table covers', () => {
        const tableKeys = new Set([...ROUTE_TABLE.map(row => `${row.method} ${normalizePath(row.mount + row.path)}`), ...USER_ROUTE_ROWS.map(row => `${row.method} ${row.path}`)]);
        const entries = [...Object.keys(NO_NAME_INPUT), ...Object.keys(NOT_COVERED_YET)];

        const staleEntries = entries.filter((entry) => {
            const matching = routes.filter(key => isListed({ [entry]: '' }, key));
            return matching.length === 0 || matching.every(key => tableKeys.has(key));
        });

        expect(staleEntries).toEqual([]);
    });

    test('a route is in at most one list', () => {
        const both = routes.filter(key => isListed(NO_NAME_INPUT, key) && isListed(NOT_COVERED_YET, key));

        expect(both).toEqual([]);
    });
});
