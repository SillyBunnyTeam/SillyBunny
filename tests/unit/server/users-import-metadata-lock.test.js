import { afterAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import archiver from 'archiver';

import { fileURLToPath } from 'node:url';

import { DEFAULT_USER } from '../../../src/constants.js';
import { setConfigFilePath } from '../../../src/util.js';
import { withSidecarLockAsync } from '../../support/util/sidecar-lock.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));

// What the import routes do next once the metadata imports are done: the wrapper of `checkForNewContent` records whether the imports had settled when the route got there.
const realDateAdded = await import('../../../src/entity-date-added.js');
const realLastChat = await import('../../../src/entity-last-chat.js');
const realContentManager = await import('../../../src/endpoints/content-manager.js');
const state = { importsPending: 0, settledAtNextStep: [], onImportCalled: null, instant: null };

// An import that the test does not examine returns at once, so that a route which stops waiting for the examined one reaches its next step before the examined one has settled.
function track(name, importFunction) {
    return (...args) => {
        if (state.instant === name) {
            return Promise.resolve();
        }
        state.importsPending++;
        state.onImportCalled?.();
        const running = importFunction(...args);
        const done = () => {
            state.importsPending--;
        };
        running.then(done, done);
        return running;
    };
}

jest.unstable_mockModule('../../../src/entity-date-added.js', () => ({
    ...realDateAdded,
    importEntityDateAdded: track('dateAdded', realDateAdded.importEntityDateAdded),
}));
jest.unstable_mockModule('../../../src/entity-last-chat.js', () => ({
    ...realLastChat,
    importEntityLastChat: track('lastChat', realLastChat.importEntityLastChat),
}));
jest.unstable_mockModule('../../../src/endpoints/content-manager.js', () => ({
    ...realContentManager,
    checkForNewContent: (...args) => {
        state.settledAtNextStep.push(state.importsPending === 0);
        return realContentManager.checkForNewContent(...args);
    },
}));

const { readReply, startAccountServer } = await import('../../support/util/user-account-harness.js');
const harness = await startAccountServer();

jest.setTimeout(30000);

const DATE_ADDED = JSON.stringify({ version: 1, characters: { initialized: true, entries: { 'Ada.png': 1000 } } });
const LAST_CHAT = JSON.stringify({ version: 1, characters: { entries: { 'Ada.png': 'first' } } });

const sourceTemp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'sillybunny-import-lock-'));
const sourceBase = path.join(sourceTemp, 'st-source');
const targetRoot = harness.userRoot(DEFAULT_USER.handle);

let admin;

beforeEach(async () => {
    await harness.reset();
    state.importsPending = 0;
    state.settledAtNextStep = [];
    state.onImportCalled = null;
    state.instant = null;
    fs.rmSync(sourceBase, { recursive: true, force: true, maxRetries: 5 });
    admin = await harness.loginAs(DEFAULT_USER);
});

afterAll(async () => {
    await harness.close();
    fs.rmSync(sourceTemp, { recursive: true, force: true, maxRetries: 5 });
});

/** Holds the lock of one sidecar of the target user, and lets it go as soon as the route starts the import of that sidecar. */
async function holdSidecarUntilImportStarts(withLock) {
    // The lock of a sidecar makes no user root, and the root of an account exists from the start.
    fs.mkdirSync(targetRoot, { recursive: true });
    let release;
    await new Promise((resolveHeld) => {
        withLock(() => new Promise((resolveEnd) => {
            release = resolveEnd;
            resolveHeld();
        }));
    });
    state.onImportCalled = () => {
        state.onImportCalled = null;
        release();
    };
}

function createZip(entries) {
    return new Promise((resolve, reject) => {
        const archive = archiver('zip');
        const chunks = [];
        archive.on('data', chunk => chunks.push(chunk));
        archive.on('end', () => resolve(Buffer.concat(chunks)));
        archive.on('error', reject);
        for (const [name, content] of Object.entries(entries)) {
            archive.append(content, { name });
        }
        archive.finalize();
    });
}

const readTargetJson = name => JSON.parse(fs.readFileSync(path.join(targetRoot, name), 'utf8'));

const SIDECARS = [
    { name: 'dateAdded', other: 'lastChat', withLock: callback => withSidecarLockAsync(realDateAdded.ENTITY_DATE_ADDED_FILE, targetRoot, callback), file: 'entity-date-added.json', content: DATE_ADDED, entries: { 'Ada.png': 1000 } },
    { name: 'lastChat', other: 'dateAdded', withLock: callback => withSidecarLockAsync(realLastChat.ENTITY_LAST_CHAT_FILE, targetRoot, callback), file: 'entity-last-chat.json', content: LAST_CHAT, entries: { 'Ada.png': 'first' } },
];

describe.each(SIDECARS)('an account import while an async update of the $file sidecar is in flight', ({ other, withLock, file, content, entries }) => {
    test('the folder import keeps the imported metadata and waits for it before it goes on', async () => {
        fs.mkdirSync(path.join(sourceBase, 'characters'), { recursive: true });
        fs.writeFileSync(path.join(sourceBase, 'characters', 'Ada.png'), 'card');
        fs.writeFileSync(path.join(sourceBase, file), content);
        state.instant = other;
        await holdSidecarUntilImportStarts(withLock);

        const { status } = await readReply(await admin.post('/api/users/import-sillytavern/folder', { sourcePath: sourceBase }));

        expect(status).toBe(200);
        expect(state.settledAtNextStep).toEqual([true]);
        expect(readTargetJson(file).characters.entries).toEqual(entries);
    });

    test('the ZIP import keeps the imported metadata and waits for it before it goes on', async () => {
        const zip = await createZip({ 'characters/Ada.png': 'card', [file]: content });
        state.instant = other;
        await holdSidecarUntilImportStarts(withLock);

        const { status } = await readReply(await admin.upload('/api/users/import-sillytavern/zip', 'backup.zip', zip));

        expect(status).toBe(200);
        expect(state.settledAtNextStep).toEqual([true]);
        expect(readTargetJson(file).characters.entries).toEqual(entries);
    });
});
