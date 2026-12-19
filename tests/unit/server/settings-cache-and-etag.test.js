/* global globalThis */
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import '../../../src/fetch-patch.js';
import { RACY_WINDOW_MS } from '../../../src/file-stamp.js';
import { setConfigFilePath } from '../../../src/util.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
const defaultDataRoot = path.join(repoRoot, 'data');

const environment = {
    SILLYTAVERN_PERFORMANCE_USEDISKCACHE: 'true',
    SILLYTAVERN_PERFORMANCE_MEMORYCACHECAPACITY: '100mb',
    SILLYTAVERN_GIT_BACKEND: 'auto',
    SILLYTAVERN_EXTENSIONS_ENABLED: 'true',
};
const originalEnvironment = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
Object.assign(process.env, environment);
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
globalThis.DATA_ROOT = defaultDataRoot;

// A cache re-reads a file until it is older than the window in which its timestamps cannot tell writes apart.
const letFilesSettle = () => new Promise(resolve => setTimeout(resolve, RACY_WINDOW_MS + 20));
const {
    router: settingsRouter,
    readPresetsFromDirectory,
    readAndParseFromDirectory,
    areFilesEqual,
} = await import('../../../src/endpoints/settings.js');
const { SETTINGS_FILE } = await import('../../../src/constants.js');

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    for (const [key, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
    process.chdir(originalWorkingDirectory);
});

function createUserDirectories(root) {
    const dirs = {
        root,
        backups: path.join(root, 'backups'),
        novelAI_Settings: path.join(root, 'NovelAI Settings'),
        openAI_Settings: path.join(root, 'OpenAI Settings'),
        textGen_Settings: path.join(root, 'TextGen Settings'),
        koboldAI_Settings: path.join(root, 'KoboldAI Settings'),
        worlds: path.join(root, 'worlds'),
        themes: path.join(root, 'themes'),
        movingUI: path.join(root, 'movingUI'),
        quickreplies: path.join(root, 'QuickReplies'),
        instruct: path.join(root, 'instruct'),
        context: path.join(root, 'context'),
        sysprompt: path.join(root, 'sysprompt'),
        reasoning: path.join(root, 'reasoning'),
        inChatAgents: path.join(root, 'InChatAgents'),
        conversations: path.join(root, 'conversations'),
    };

    for (const dirPath of Object.values(dirs)) {
        fs.mkdirSync(dirPath, { recursive: true });
    }

    fs.writeFileSync(path.join(root, SETTINGS_FILE), JSON.stringify({ _version: 1, username: 'Bunny' }, null, 2));
    fs.writeFileSync(path.join(dirs.openAI_Settings, 'Alpha.json'), JSON.stringify({ temperature: 0.7 }));
    fs.writeFileSync(path.join(dirs.openAI_Settings, 'Broken.json'), '{not valid json');
    fs.writeFileSync(path.join(dirs.novelAI_Settings, 'Novel.json'), JSON.stringify({ temp: 1.0 }));
    fs.writeFileSync(path.join(dirs.textGen_Settings, 'TextGen.json'), JSON.stringify({ top_p: 0.9 }));
    fs.writeFileSync(path.join(dirs.koboldAI_Settings, 'Kobold.json'), JSON.stringify({ rep_pen: 1.1 }));
    fs.writeFileSync(path.join(dirs.worlds, 'LoreOne.json'), JSON.stringify({ entries: {} }));
    fs.writeFileSync(path.join(dirs.themes, 'Dark.json'), JSON.stringify({ name: 'Dark', nested: { accent: 'blue' } }));
    fs.writeFileSync(path.join(dirs.instruct, 'Default.json'), JSON.stringify({ name: 'Default' }));
    fs.writeFileSync(path.join(dirs.context, 'Story.json'), JSON.stringify({ name: 'Story' }));
    fs.writeFileSync(path.join(dirs.sysprompt, 'Helpful.json'), JSON.stringify({ name: 'Helpful' }));
    fs.writeFileSync(path.join(dirs.reasoning, 'Think.json'), JSON.stringify({ name: 'Think' }));
    fs.writeFileSync(path.join(dirs.inChatAgents, 'Helper.json'), JSON.stringify({ name: 'Helper' }));

    return dirs;
}

describe('hot APIs: settings cache, ETag, and backup comparison', () => {
    let tempRoot;
    let directories;
    let server;
    let baseUrl;

    beforeAll(async () => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-perf-settings-'));
        directories = createUserDirectories(tempRoot);

        const app = express();
        app.use(express.json({ limit: '10mb' }));
        app.use((req, _res, next) => {
            req.user = { profile: { handle: 'perf-test-user' }, directories };
            next();
        });
        app.use('/api/settings', settingsRouter);

        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        if (server) {
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        }
        if (tempRoot) {
            removeTempDir(tempRoot);
        }
    });

    async function fetchSettings(headers = {}) {
        const res = await fetch(`${baseUrl}/api/settings/get`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: '{}',
        });
        const text = await res.text();
        return {
            status: res.status,
            etag: res.headers.get('etag'),
            body: text ? JSON.parse(text) : null,
        };
    }

    test('caches preset and parsed directory files by file stamp and emits a stable ETag', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        await letFilesSettle();

        const first = await fetchSettings();
        expect(first.status).toBe(200);
        expect(first.etag).toMatch(/^W\/"[A-Za-z0-9_-]+"$/);
        expect(first.body.openai_setting_names).toEqual(['Alpha']);
        expect(first.body.themes).toEqual([{ name: 'Dark', nested: { accent: 'blue' } }]);
        expect(first.body.world_names).toEqual(['LoreOne']);

        const readSpy = jest.spyOn(fs, 'readFileSync');
        const second = await fetchSettings();
        expect(second.status).toBe(200);
        expect(second.etag).toBe(first.etag);
        expect(second.body).toEqual(first.body);
        expect(readSpy).not.toHaveBeenCalled();

        const notModified = await fetchSettings({ 'If-None-Match': first.etag });
        expect(notModified.status).toBe(304);
        expect(notModified.etag).toBe(first.etag);
        expect(notModified.body).toBeNull();
        expect(readSpy).not.toHaveBeenCalled();
    });

    test('invalidates cached files and ETag automatically on modify, add, and delete', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});

        const initial = await fetchSettings();
        expect(initial.status).toBe(200);

        // Modify an existing theme (change content + bump mtime to be immune to coarse FS clocks)
        const themePath = path.join(directories.themes, 'Dark.json');
        fs.writeFileSync(themePath, JSON.stringify({ name: 'Dark', nested: { accent: 'violet' } }));
        const future = new Date(Date.now() + 5000);
        fs.utimesSync(themePath, future, future);

        const afterModify = await fetchSettings({ 'If-None-Match': initial.etag });
        expect(afterModify.status).toBe(200);
        expect(afterModify.etag).not.toBe(initial.etag);
        expect(afterModify.body.themes).toEqual([{ name: 'Dark', nested: { accent: 'violet' } }]);

        // Add a new OpenAI preset and a new world file
        const addedPresetPath = path.join(directories.openAI_Settings, 'Beta.json');
        const addedWorldPath = path.join(directories.worlds, 'LoreTwo.json');
        fs.writeFileSync(addedPresetPath, JSON.stringify({ temperature: 0.95 }));
        fs.writeFileSync(addedWorldPath, JSON.stringify({ entries: {} }));

        const afterAdd = await fetchSettings({ 'If-None-Match': afterModify.etag });
        expect(afterAdd.status).toBe(200);
        expect(afterAdd.etag).not.toBe(afterModify.etag);
        expect(afterAdd.body.openai_setting_names).toEqual(['Alpha', 'Beta']);
        expect(afterAdd.body.world_names).toEqual(['LoreOne', 'LoreTwo']);

        // Delete the added files
        fs.unlinkSync(addedPresetPath);
        fs.unlinkSync(addedWorldPath);

        const afterDelete = await fetchSettings({ 'If-None-Match': afterAdd.etag });
        expect(afterDelete.status).toBe(200);
        expect(afterDelete.etag).not.toBe(afterAdd.etag);
        expect(afterDelete.body.openai_setting_names).toEqual(['Alpha']);
        expect(afterDelete.body.world_names).toEqual(['LoreOne']);
    });

    test('returns fresh copies from readAndParseFromDirectory and readPresetsFromDirectory so caller mutations do not poison the cache', () => {
        const themesFirst = readAndParseFromDirectory(directories.themes);
        expect(themesFirst.length).toBe(1);
        themesFirst[0].name = 'Mutated';
        themesFirst[0].nested.accent = 'corrupted';
        themesFirst.push({ name: 'Injected' });

        const themesSecond = readAndParseFromDirectory(directories.themes);
        expect(themesSecond).toEqual([{ name: 'Dark', nested: { accent: 'violet' } }]);

        const presetsFirst = readPresetsFromDirectory(directories.openAI_Settings, { removeFileExtension: true });
        presetsFirst.fileNames.push('Injected');
        presetsFirst.fileContents.push('{}');

        const presetsSecond = readPresetsFromDirectory(directories.openAI_Settings, { removeFileExtension: true });
        expect(presetsSecond.fileNames).toEqual(['Alpha']);
        expect(presetsSecond.fileContents.length).toBe(1);
    });

    test('areFilesEqual short-circuits on stat.size mismatch before reading file bytes', () => {
        const fileA = path.join(tempRoot, 'eq-a.bin');
        const fileB = path.join(tempRoot, 'eq-b.bin');
        const fileC = path.join(tempRoot, 'eq-c.bin');
        fs.writeFileSync(fileA, Buffer.from([1, 2, 3, 4]));
        fs.writeFileSync(fileB, Buffer.from([1, 2, 3, 4, 5]));
        fs.writeFileSync(fileC, Buffer.from([1, 2, 3, 9]));

        const readSpy = jest.spyOn(fs, 'readFileSync');
        expect(areFilesEqual(fileA, fileB)).toBe(false);
        expect(readSpy).not.toHaveBeenCalled();

        expect(areFilesEqual(fileA, fileA)).toBe(true);
        expect(areFilesEqual(fileA, fileC)).toBe(false);
        expect(areFilesEqual(fileA, path.join(tempRoot, 'missing.bin'))).toBe(false);
    });

    test('readAndParseFromDirectory isolates cache entries by file extension in the same directory', async () => {
        const multiDir = path.join(tempRoot, 'multi-ext');
        fs.mkdirSync(multiDir, { recursive: true });
        fs.writeFileSync(path.join(multiDir, 'note.txt'), 'hello txt');
        fs.writeFileSync(path.join(multiDir, 'doc.md'), 'hello md');
        await letFilesSettle();

        expect(readAndParseFromDirectory(multiDir, '.txt')).toEqual(['hello txt']);
        expect(readAndParseFromDirectory(multiDir, '.md')).toEqual(['hello md']);

        const readSpy = jest.spyOn(fs, 'readFileSync');
        expect(readAndParseFromDirectory(multiDir, '.txt')).toEqual(['hello txt']);
        expect(readAndParseFromDirectory(multiDir, '.md')).toEqual(['hello md']);
        expect(readSpy).not.toHaveBeenCalled();
    });
});
