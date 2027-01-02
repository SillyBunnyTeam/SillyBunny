/* global globalThis */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stageServerPluginRelease } from '../../../src/server-plugin-manager.js';

const HOSTILE_TO_STRING = { toString: 1 };
const HOSTILE_VALUE_OF = { valueOf: 1, toString: 1 };

const originalCommandLineArgs = globalThis.COMMAND_LINE_ARGS;

let server;
let baseUrl;
let tempRoot;
let configPath;
let activeDirectories;
let initialConfigYaml;

function createUserDirectories(baseDirectory) {
    const root = path.join(baseDirectory, 'user-root');
    const thumbnails = path.join(root, 'thumbnails');
    const directories = {
        root,
        characters: path.join(root, 'characters'),
        backgrounds: path.join(root, 'backgrounds'),
        avatars: path.join(root, 'User Avatars'),
        thumbnails,
        thumbnailsBg: path.join(thumbnails, 'bg'),
        thumbnailsAvatar: path.join(thumbnails, 'avatar'),
        thumbnailsPersona: path.join(thumbnails, 'persona'),
        thumbnailsBgMobile: path.join(thumbnails, 'bg', 'mobile'),
        thumbnailsAvatarMobile: path.join(thumbnails, 'avatar', 'mobile'),
        thumbnailsPersonaMobile: path.join(thumbnails, 'persona', 'mobile'),
    };
    for (const dir of [directories.characters, directories.backgrounds, directories.avatars]) {
        fs.mkdirSync(dir, { recursive: true });
    }
    return directories;
}

function getThumbnailSubdirs(directories) {
    return [
        directories.thumbnailsBg,
        directories.thumbnailsAvatar,
        directories.thumbnailsPersona,
        directories.thumbnailsBgMobile,
        directories.thumbnailsAvatarMobile,
        directories.thumbnailsPersonaMobile,
    ];
}

async function postJson(routePath, body, { admin = true } = {}) {
    const response = await fetch(`${baseUrl}/api/server-admin${routePath}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(admin ? { 'X-Test-Admin': 'true' } : {}),
        },
        body: JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        json = null;
    }
    return { status: response.status, body: json, text };
}

beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-server-admin-routes-'));
    configPath = path.join(tempRoot, 'config.yaml');
    initialConfigYaml = [
        'port: 8000',
        'thumbnails:',
        '  enabled: true',
        '  format: png',
        '  quality: 100',
        'claude:',
        '  enableSystemPromptCache: false',
        '  cachingAtDepth: -1',
        'gemini:',
        '  apiVersion: v1beta',
        '',
    ].join('\n');
    fs.writeFileSync(configPath, initialConfigYaml);
    globalThis.COMMAND_LINE_ARGS = { ...(originalCommandLineArgs ?? {}), configPath };
    const { setConfigFilePath } = await import('../../../src/util.js');
    setConfigFilePath(configPath);
    const { router } = await import('../../../src/endpoints/server-admin.js');

    const app = express();
    app.use(express.json({ strict: false }));
    app.use((request, _response, next) => {
        request.user = {
            profile: {
                handle: 'admin-test',
                admin: request.headers['x-test-admin'] === 'true',
            },
            directories: activeDirectories,
        };
        next();
    });
    app.use('/api/server-admin', router);

    await new Promise(resolve => {
        server = app.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
    fs.writeFileSync(configPath, initialConfigYaml);
    const runDir = fs.mkdtempSync(path.join(tempRoot, 'user-'));
    activeDirectories = createUserDirectories(runDir);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
    jest.restoreAllMocks();
});

afterAll(async () => {
    if (server) {
        await new Promise(resolve => server.close(resolve));
    }
    if (originalCommandLineArgs === undefined) {
        delete globalThis.COMMAND_LINE_ARGS;
    } else {
        globalThis.COMMAND_LINE_ARGS = originalCommandLineArgs;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('POST /api/server-admin/security-risks', () => {
    afterEach(() => {
        globalThis.COMMAND_LINE_ARGS = { ...(originalCommandLineArgs ?? {}), configPath };
    });

    test.each([
        ['is open to the network', { listen: true }, true],
        ['has a password in front', { listen: true, basicAuthMode: true }, false],
        ['has a whitelist', { listen: true, whitelistMode: true }, false],
        ['listens on this machine only', { listen: false }, false],
    ])('says whether a server without accounts %s', async (_name, args, networkOpen) => {
        globalThis.COMMAND_LINE_ARGS = { ...args, configPath };
        const answer = await postJson('/security-risks', {});
        expect(answer).toMatchObject({ status: 200, body: { networkOpen, csrfDisabled: false, accountsWithoutPassword: 0 } });
    });

    test('is for administrators', async () => {
        expect((await postJson('/security-risks', {}, { admin: false })).status).toBe(403);
    });
});

describe('POST /api/server-admin/thumbnails/clear-cache', () => {
    test('rejects non-admin users with 403 and leaves cached thumbnails untouched', async () => {
        fs.mkdirSync(activeDirectories.thumbnailsAvatar, { recursive: true });
        const sampleThumb = path.join(activeDirectories.thumbnailsAvatar, 'hero.png');
        fs.writeFileSync(sampleThumb, 'thumb');

        const response = await postJson('/thumbnails/clear-cache', {}, { admin: false });

        expect(response.status).toBe(403);
        expect(fs.existsSync(sampleThumb)).toBe(true);
    });

    test('deletes all desktop and mobile thumbnails recursively, recreates all 6 directories, and leaves sibling user folders untouched', async () => {
        const subdirs = getThumbnailSubdirs(activeDirectories);
        for (const [index, dir] of subdirs.entries()) {
            fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
            fs.writeFileSync(path.join(dir, `item-${index}.png`), 'data');
            fs.writeFileSync(path.join(dir, 'nested', `deep-${index}.jpg`), 'deep');
        }
        fs.writeFileSync(path.join(activeDirectories.thumbnails, 'loose.png'), 'loose');

        const characterFile = path.join(activeDirectories.characters, 'keep.png');
        const backgroundFile = path.join(activeDirectories.backgrounds, 'keep.jpg');
        const avatarFile = path.join(activeDirectories.avatars, 'keep.png');
        fs.writeFileSync(characterFile, 'char');
        fs.writeFileSync(backgroundFile, 'bg');
        fs.writeFileSync(avatarFile, 'avatar');

        const response = await postJson('/thumbnails/clear-cache', {});

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            ok: true,
            cleared: {
                directory: path.resolve(activeDirectories.thumbnails),
                filesDeleted: 13,
            },
            message: 'Cleared 13 cached thumbnail files.',
        });

        for (const dir of subdirs) {
            expect(fs.existsSync(dir)).toBe(true);
            const expectedEntries = [activeDirectories.thumbnailsBg, activeDirectories.thumbnailsAvatar, activeDirectories.thumbnailsPersona].includes(dir)
                ? ['mobile']
                : [];
            expect(fs.readdirSync(dir)).toEqual(expectedEntries);
        }
        expect(fs.existsSync(path.join(activeDirectories.thumbnails, 'loose.png'))).toBe(false);
        expect(fs.readFileSync(characterFile, 'utf8')).toBe('char');
        expect(fs.readFileSync(backgroundFile, 'utf8')).toBe('bg');
        expect(fs.readFileSync(avatarFile, 'utf8')).toBe('avatar');
    });

    test('reports singular wording when exactly one cached thumbnail file is deleted', async () => {
        fs.mkdirSync(activeDirectories.thumbnailsBg, { recursive: true });
        fs.writeFileSync(path.join(activeDirectories.thumbnailsBg, 'only.png'), 'only');

        const response = await postJson('/thumbnails/clear-cache', {});

        expect(response.status).toBe(200);
        expect(response.body.cleared.filesDeleted).toBe(1);
        expect(response.body.message).toBe('Cleared 1 cached thumbnail file.');
    });

    test('handles a missing or empty thumbnail directory by returning 0 and recreating all 6 directories', async () => {
        expect(fs.existsSync(activeDirectories.thumbnails)).toBe(false);

        const response = await postJson('/thumbnails/clear-cache', {});

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            ok: true,
            cleared: {
                directory: path.resolve(activeDirectories.thumbnails),
                filesDeleted: 0,
            },
            message: 'Cleared 0 cached thumbnail files.',
        });
        for (const dir of getThumbnailSubdirs(activeDirectories)) {
            expect(fs.existsSync(dir)).toBe(true);
            const expectedEntries = [activeDirectories.thumbnailsBg, activeDirectories.thumbnailsAvatar, activeDirectories.thumbnailsPersona].includes(dir)
                ? ['mobile']
                : [];
            expect(fs.readdirSync(dir)).toEqual(expectedEntries);
        }
    });

    test('rejects thumbnail paths outside the active user root or thumbnail root with 400', async () => {
        const outsideDir = path.join(path.dirname(activeDirectories.root), 'user-root-escape');
        fs.mkdirSync(outsideDir, { recursive: true });
        const outsideFile = path.join(outsideDir, 'precious.txt');
        fs.writeFileSync(outsideFile, 'do-not-delete');

        activeDirectories = { ...activeDirectories, thumbnails: activeDirectories.root };
        const sameAsRoot = await postJson('/thumbnails/clear-cache', {});
        expect(sameAsRoot.status).toBe(400);
        expect(sameAsRoot.body.error).toContain('outside the active user data folder');

        const freshDirs = createUserDirectories(fs.mkdtempSync(path.join(tempRoot, 'prefix-')));
        const prefixSiblingDir = `${freshDirs.root}-escape`;
        fs.mkdirSync(prefixSiblingDir, { recursive: true });
        const prefixSiblingFile = path.join(prefixSiblingDir, 'precious-sibling.txt');
        fs.writeFileSync(prefixSiblingFile, 'do-not-delete-sibling');
        activeDirectories = { ...freshDirs, thumbnails: prefixSiblingDir };
        const siblingEscape = await postJson('/thumbnails/clear-cache', {});
        expect(siblingEscape.status).toBe(400);
        expect(siblingEscape.body.error).toContain('outside the active user data folder');

        activeDirectories = { ...freshDirs, thumbnailsBg: outsideDir };
        const subdirEscape = await postJson('/thumbnails/clear-cache', {});
        expect(subdirEscape.status).toBe(400);
        expect(subdirEscape.body.error).toContain('outside the thumbnail cache folder');

        activeDirectories = null;
        const missingDirs = await postJson('/thumbnails/clear-cache', {});
        expect(missingDirs.status).toBe(400);
        expect(missingDirs.body.error).toContain('Thumbnail directory configuration is unavailable');

        expect(fs.readFileSync(outsideFile, 'utf8')).toBe('do-not-delete');
        expect(fs.readFileSync(prefixSiblingFile, 'utf8')).toBe('do-not-delete-sibling');
    });
});

describe('POST /api/server-admin/config/thumbnail-settings/save cache clearing', () => {
    test('clears cached thumbnails when clearCache is true and preserves them when false', async () => {
        fs.mkdirSync(activeDirectories.thumbnailsAvatar, { recursive: true });
        const thumbPath = path.join(activeDirectories.thumbnailsAvatar, 'cached.png');
        fs.writeFileSync(thumbPath, 'cached');

        const saveKeep = await postJson('/config/thumbnail-settings/save', {
            settings: { enabled: true, format: 'jpg', quality: 88, dimensions: { bg: [240, 135], avatar: [400, 600], persona: [400, 600] } },
            mobileSettings: { enabled: true, format: 'jpg', quality: 80, dimensions: { bg: [240, 135], avatar: [320, 480], persona: [320, 480] } },
            clearCache: false,
        });
        expect(saveKeep.status).toBe(200);
        expect(saveKeep.body.cleared).toBeNull();
        expect(fs.existsSync(thumbPath)).toBe(true);

        const saveClear = await postJson('/config/thumbnail-settings/save', {
            settings: { enabled: true, format: 'png', quality: 95, dimensions: { bg: [240, 135], avatar: [500, 750], persona: [500, 750] } },
            mobileSettings: { enabled: true, format: 'jpg', quality: 82, dimensions: { bg: [240, 135], avatar: [320, 480], persona: [320, 480] } },
            clearCache: true,
        });
        expect(saveClear.status).toBe(200);
        expect(saveClear.body.cleared).toEqual({
            directory: path.resolve(activeDirectories.thumbnails),
            filesDeleted: 1,
        });
        expect(saveClear.body.message).toBe('Thumbnail settings saved and 1 cached file cleared.');
        expect(fs.existsSync(thumbPath)).toBe(false);
    });

    test('validates thumbnail directory containment before writing config.yaml when clearCache is true', async () => {
        activeDirectories = { ...activeDirectories, thumbnails: activeDirectories.root };

        const response = await postJson('/config/thumbnail-settings/save', {
            settings: { enabled: false, format: 'jpg', quality: 50, dimensions: { bg: [120, 68], avatar: [200, 300], persona: [200, 300] } },
            mobileSettings: { enabled: false, format: 'jpg', quality: 50, dimensions: { bg: [120, 68], avatar: [200, 300], persona: [200, 300] } },
            clearCache: true,
        });

        expect(response.status).toBe(400);
        expect(fs.readFileSync(configPath, 'utf8')).toBe(initialConfigYaml);
    });
});

describe('server-admin hostile input validation (HTTP 400)', () => {
    test.each([
        ['hostile toString object in content', { content: HOSTILE_TO_STRING }],
        ['plain object in content', { content: {} }],
        ['array in content', { content: ['port: 8000'] }],
        ['number in content', { content: 8000 }],
        ['whitespace-only content', { content: '   \n\t  ' }],
        ['comment-only YAML in content', { content: '# comment only\n' }],
        ['document-end marker only in content', { content: '...\n' }],
        ['scalar YAML root in content', { content: '"hello"\n' }],
        ['sequence YAML root in content', { content: '[1, 2]\n' }],
        ['hostile object in restart', { content: 'port: 8000\n', restart: HOSTILE_TO_STRING }],
        ['string in restart', { content: 'port: 8000\n', restart: 'true' }],
        ['number in restart', { content: 'port: 8000\n', restart: 1 }],
        ['null in expectedLastModifiedMs', { content: 'port: 8000\n', expectedLastModifiedMs: null }],
        ['empty string in expectedLastModifiedMs', { content: 'port: 8000\n', expectedLastModifiedMs: '' }],
        ['numeric string in expectedLastModifiedMs', { content: 'port: 8000\n', expectedLastModifiedMs: '1700000000000' }],
        ['hostile object in expectedLastModifiedMs', { content: 'port: 8000\n', expectedLastModifiedMs: HOSTILE_VALUE_OF }],
        ['NaN string in expectedLastModifiedMs', { content: 'port: 8000\n', expectedLastModifiedMs: 'NaN' }],
        ['Infinity string in expectedLastModifiedMs', { content: 'port: 8000\n', expectedLastModifiedMs: 'Infinity' }],
        ['non-object array body', ['port: 8000']],
        ['null JSON body', null],
        ['number JSON body', 123],
        ['string JSON body', 'port: 8000'],
        ['boolean JSON body', true],
    ])('/config/save rejects %s with 400 and never modifies config.yaml', async (_label, payload) => {
        const response = await postJson('/config/save', payload);

        expect(response.status).toBe(400);
        expect(fs.readFileSync(configPath, 'utf8')).toBe(initialConfigYaml);
    });

    test('/config/save rejects a comments-only config because it would replace config.yaml with an empty config', async () => {
        const response = await postJson('/config/save', { content: '# every setting removed\n' });

        expect(response.status).toBe(400);
        expect(response.body.error).toBe('Config content must be a YAML mapping.');
        expect(fs.readFileSync(configPath, 'utf8')).toBe(initialConfigYaml);
    });

    test.each([
        ['/config/save', { content: 'port: 8000\n' }],
        ['/config/chat-completions/save', { settings: {} }],
        ['/config/thumbnail-settings/save', {}],
    ])('%s answers 409 for a stale expectedLastModifiedMs and accepts the current one', async (routePath, payload) => {
        const currentMs = fs.statSync(configPath).mtimeMs;

        const stale = await postJson(routePath, { ...payload, expectedLastModifiedMs: currentMs - 5000 });
        expect(stale.status).toBe(409);
        expect(fs.readFileSync(configPath, 'utf8')).toBe(initialConfigYaml);

        const current = await postJson(routePath, { ...payload, expectedLastModifiedMs: currentMs });
        expect(current.status).toBe(200);
    });

    test.each([
        ['array settings', { settings: [] }],
        ['null settings', { settings: null }],
        ['array claude settings', { settings: { claude: [] } }],
        ['hostile cachingAtDepth', { settings: { claude: { cachingAtDepth: HOSTILE_VALUE_OF } } }],
        ['NaN string cachingAtDepth', { settings: { claude: { cachingAtDepth: 'NaN' } } }],
        ['hostile enableSystemPromptCache', { settings: { claude: { enableSystemPromptCache: HOSTILE_TO_STRING } } }],
        ['hostile gemini apiVersion', { settings: { gemini: { apiVersion: HOSTILE_TO_STRING } } }],
        ['hostile restart', { settings: {}, restart: HOSTILE_TO_STRING }],
        ['string restart', { settings: {}, restart: 'false' }],
        ['number enableSystemPromptCache', { settings: { claude: { enableSystemPromptCache: 1 } } }],
        ['null expectedLastModifiedMs', { settings: {}, expectedLastModifiedMs: null }],
        ['empty string expectedLastModifiedMs', { settings: {}, expectedLastModifiedMs: '' }],
        ['hostile expectedLastModifiedMs', { settings: {}, expectedLastModifiedMs: HOSTILE_VALUE_OF }],
        ['non-object array body', []],
        ['null JSON body', null],
    ])('/config/chat-completions/save rejects %s with 400 and never modifies config.yaml', async (_label, payload) => {
        const response = await postJson('/config/chat-completions/save', payload);

        expect(response.status).toBe(400);
        expect(fs.readFileSync(configPath, 'utf8')).toBe(initialConfigYaml);
    });

    test.each([
        ['array settings', { settings: [] }],
        ['null settings', { settings: null }],
        ['null mobileSettings', { mobileSettings: null }],
        ['hostile format', { settings: { format: HOSTILE_TO_STRING } }],
        ['hostile quality', { settings: { quality: HOSTILE_VALUE_OF } }],
        ['Infinity string quality', { settings: { quality: 'Infinity' } }],
        ['hostile dimensions object', { settings: { dimensions: [] } }],
        ['non-array dimensions pair', { settings: { dimensions: { bg: HOSTILE_TO_STRING } } }],
        ['hostile dimension entry', { settings: { dimensions: { bg: [HOSTILE_VALUE_OF, 135] } } }],
        ['invalid mobileSettings type', { mobileSettings: 'invalid' }],
        ['hostile clearCache', { clearCache: HOSTILE_TO_STRING }],
        ['string clearCache', { clearCache: 'true' }],
        ['number thumbnail enabled', { settings: { enabled: 1 } }],
        ['null expectedLastModifiedMs', { expectedLastModifiedMs: null }],
        ['empty string expectedLastModifiedMs', { expectedLastModifiedMs: '' }],
        ['non-object array body', []],
        ['null JSON body', null],
    ])('/config/thumbnail-settings/save rejects %s with 400 and never modifies config.yaml', async (_label, payload) => {
        const response = await postJson('/config/thumbnail-settings/save', payload);

        expect(response.status).toBe(400);
        expect(fs.readFileSync(configPath, 'utf8')).toBe(initialConfigYaml);
    });

    test.each([
        ['hostile limit', { limit: HOSTILE_VALUE_OF }],
        ['non-numeric string limit', { limit: 'not-a-number' }],
        ['NaN string limit', { limit: 'NaN' }],
        ['Infinity string limit', { limit: 'Infinity' }],
        ['hostile afterId', { afterId: HOSTILE_VALUE_OF }],
        ['array afterId', { afterId: [1] }],
        ['non-object array body', []],
        ['null JSON body', null],
        ['number JSON body', 42],
    ])('/logs rejects %s with 400', async (_label, payload) => {
        const response = await postJson('/logs', payload);
        expect(response.status).toBe(400);
    });

    test('/logs accepts valid numeric and omitted parameters', async () => {
        const emptyResponse = await postJson('/logs', {});
        expect(emptyResponse.status).toBe(200);
        expect(Array.isArray(emptyResponse.body.entries)).toBe(true);

        const boundedResponse = await postJson('/logs', { limit: 50, afterId: 0 });
        expect(boundedResponse.status).toBe(200);
        expect(Array.isArray(boundedResponse.body.entries)).toBe(true);
    });

    test.each([
        ['hostile branch object', { branch: HOSTILE_TO_STRING }],
        ['plain object branch', { branch: {} }],
        ['array branch', { branch: ['staging'] }],
        ['numeric branch', { branch: 123 }],
        ['hostile autoStash object', { branch: 'staging', autoStash: HOSTILE_TO_STRING }],
        ['string autoStash', { branch: 'staging', autoStash: 'true' }],
        ['number autoStash', { branch: 'staging', autoStash: 1 }],
        ['non-object array body', []],
        ['null JSON body', null],
    ])('/switch-branch rejects %s with 400', async (_label, payload) => {
        const response = await postJson('/switch-branch', payload);
        expect(response.status).toBe(400);
    });

    test.each([
        ['hostile directoryName', { directoryName: HOSTILE_TO_STRING, targetVersion: '1.2.3' }, 'invalid_directory'],
        ['hostile targetVersion', { directoryName: 'example-plugin', targetVersion: HOSTILE_TO_STRING }, 'invalid_version'],
        ['non-object array body', [], 'server_plugin_update_failed'],
        ['null JSON body', null, 'server_plugin_update_failed'],
    ])('/server-plugins/apply-release rejects %s over HTTP with 400', async (_label, payload, expectedCode) => {
        const response = await postJson('/server-plugins/apply-release', payload);
        expect(response.status).toBe(400);
        expect(response.body.code).toBe(expectedCode);
    });

    test.each([
        ['hostile targetVersion', { directoryName: 'example-plugin', targetVersion: HOSTILE_TO_STRING }, 'invalid_version'],
        ['plain object targetVersion', { directoryName: 'example-plugin', targetVersion: {} }, 'invalid_version'],
        ['hostile directoryName', { directoryName: HOSTILE_TO_STRING, targetVersion: '1.2.3' }, 'invalid_directory'],
        ['array directoryName', { directoryName: ['example-plugin'], targetVersion: '1.2.3' }, 'invalid_directory'],
    ])('stageServerPluginRelease rejects %s with 400 instead of TypeError', async (_label, input, expectedCode) => {
        await expect(stageServerPluginRelease({
            pluginsRoot: path.join(tempRoot, 'plugins'),
            ...input,
        })).rejects.toMatchObject({
            status: 400,
            code: expectedCode,
        });
    });
});
