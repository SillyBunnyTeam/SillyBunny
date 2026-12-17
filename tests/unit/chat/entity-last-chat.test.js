import { afterEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    ENTITY_LAST_CHAT_FILE,
    getEntityLastChat,
    importEntityLastChat,
    readEntityLastChats,
    removeEntityLastChatAsync,
    rollbackEntityLastChatMoveAsync,
    setEntityLastChatAsync,
    stageEntityLastChatMoveAsync,
} from '../../../src/entity-last-chat.js';
import { withSidecarLockAsync } from '../../support/util/sidecar-lock.js';

const tempDirectories = [];

function createUserRoot() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-last-chat-'));
    tempDirectories.push(directory);
    return directory;
}

afterEach(() => {
    jest.restoreAllMocks();
    for (const directory of tempDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

describe('entity last chat metadata', () => {
    test('records and reads back a character\'s last opened chat', async () => {
        const userRoot = createUserRoot();

        expect(getEntityLastChat(userRoot, 'Alice.png')).toBeUndefined();
        expect(readEntityLastChats(userRoot).size).toBe(0);

        await setEntityLastChatAsync(userRoot, 'Alice.png', 'Alice - 2026-07-31');

        expect(getEntityLastChat(userRoot, 'Alice.png')).toBe('Alice - 2026-07-31');
        expect(readEntityLastChats(userRoot).get('Alice.png')).toBe('Alice - 2026-07-31');
    });

    test('reading never creates the store file', () => {
        const userRoot = createUserRoot();
        const filePath = path.join(userRoot, ENTITY_LAST_CHAT_FILE);

        readEntityLastChats(userRoot);
        getEntityLastChat(userRoot, 'Alice.png');

        expect(fs.existsSync(filePath)).toBe(false);
    });

    test('re-recording the same chat leaves the store file untouched', async () => {
        const userRoot = createUserRoot();
        const filePath = path.join(userRoot, ENTITY_LAST_CHAT_FILE);
        await setEntityLastChatAsync(userRoot, 'Alice.png', 'Alice - 2026-07-31');
        const firstWrite = fs.statSync(filePath).mtimeMs;

        await setEntityLastChatAsync(userRoot, 'Alice.png', 'Alice - 2026-07-31');

        expect(fs.statSync(filePath).mtimeMs).toBe(firstWrite);
    });

    test('an empty chat name drops the entry so the card can take over again', async () => {
        const userRoot = createUserRoot();
        await setEntityLastChatAsync(userRoot, 'Alice.png', 'Alice - 2026-07-31');

        await setEntityLastChatAsync(userRoot, 'Alice.png', '   ');

        expect(getEntityLastChat(userRoot, 'Alice.png')).toBeUndefined();
    });

    test('a rename carries the entry over, falling back to the card value', async () => {
        const userRoot = createUserRoot();
        await setEntityLastChatAsync(userRoot, 'Alice.png', 'Alice - 2026-07-31');

        const moved = await stageEntityLastChatMoveAsync(userRoot, 'Alice.png', 'Alicia.png');
        await removeEntityLastChatAsync(userRoot, 'Alice.png');

        expect(moved.chatName).toBe('Alice - 2026-07-31');
        expect(getEntityLastChat(userRoot, 'Alice.png')).toBeUndefined();
        expect(getEntityLastChat(userRoot, 'Alicia.png')).toBe('Alice - 2026-07-31');

        // A card that predates the sidecar has no entry to move, so the value
        // embedded in the card is adopted instead.
        const adopted = await stageEntityLastChatMoveAsync(userRoot, 'Bob.png', 'Bobby.png', 'Bob - 2026-07-30');
        expect(adopted.chatName).toBe('Bob - 2026-07-30');
        expect(getEntityLastChat(userRoot, 'Bobby.png')).toBe('Bob - 2026-07-30');
    });

    test('removal clears the entry', async () => {
        const userRoot = createUserRoot();
        await setEntityLastChatAsync(userRoot, 'Alice.png', 'Alice - 2026-07-31');

        expect(await removeEntityLastChatAsync(userRoot, 'Alice.png')).toBe('Alice - 2026-07-31');
        expect(getEntityLastChat(userRoot, 'Alice.png')).toBeUndefined();
    });

    test('a corrupt store is preserved and replaced rather than throwing', () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const userRoot = createUserRoot();
        const filePath = path.join(userRoot, ENTITY_LAST_CHAT_FILE);
        fs.writeFileSync(filePath, '{ not json', 'utf8');

        expect(readEntityLastChats(userRoot).size).toBe(0);
        expect(fs.readdirSync(userRoot).some(file => file.includes('.corrupt-'))).toBe(true);
    });

    test('an import keeps local entries the imported store does not carry', async () => {
        const userRoot = createUserRoot();
        await setEntityLastChatAsync(userRoot, 'Local.png', 'Local - 2026-07-31');

        await importEntityLastChat(userRoot, {
            version: 1,
            characters: { entries: { 'Imported.png': 'Imported - 2026-07-20' } },
        });

        const entries = readEntityLastChats(userRoot);
        expect(entries.get('Imported.png')).toBe('Imported - 2026-07-20');
        expect(entries.get('Local.png')).toBe('Local - 2026-07-31');
    });

    test('an import keeps its entries when an async update of the same user is in flight', async () => {
        const userRoot = createUserRoot();
        await setEntityLastChatAsync(userRoot, 'Local.png', 'Local - 2026-07-31');
        let markHeld;
        const held = new Promise((resolve) => {
            markHeld = resolve;
        });
        let endUpdate;
        const inFlight = withSidecarLockAsync(ENTITY_LAST_CHAT_FILE, userRoot, () => new Promise((resolve) => {
            endUpdate = resolve;
            markHeld();
        }));
        await held;

        const importing = (async () => importEntityLastChat(userRoot, {
            version: 1,
            characters: { entries: { 'Imported.png': 'Imported - 2026-07-20' } },
        }))();
        const outcome = importing.then(() => null, error => error);
        endUpdate();
        await inFlight;

        expect(await outcome).toBeNull();
        const entries = readEntityLastChats(userRoot);
        expect(entries.get('Imported.png')).toBe('Imported - 2026-07-20');
        expect(entries.get('Local.png')).toBe('Local - 2026-07-31');
    });

    test('non-string IDs are rejected', async () => {
        const userRoot = createUserRoot();

        expect(() => getEntityLastChat(userRoot, '')).toThrow(TypeError);
        await expect(setEntityLastChatAsync(userRoot, null, 'chat')).rejects.toThrow(TypeError);
        await expect(removeEntityLastChatAsync(userRoot, undefined)).rejects.toThrow(TypeError);
        await expect(stageEntityLastChatMoveAsync(userRoot, 'Alice.png', '')).rejects.toThrow(TypeError);
    });

    test('concurrent A -> B -> A setEntityLastChatAsync writes preserve FIFO order without bypassing the queue', async () => {
        const userRoot = createUserRoot();
        await setEntityLastChatAsync(userRoot, 'Alice.png', 'chat-A');

        const first = setEntityLastChatAsync(userRoot, 'Alice.png', 'chat-B');
        const second = setEntityLastChatAsync(userRoot, 'Alice.png', 'chat-A');
        await Promise.all([first, second]);

        expect(getEntityLastChat(userRoot, 'Alice.png')).toBe('chat-A');
    });

    test('stageEntityLastChatMoveAsync preserves the old entry and rollback restores both IDs', async () => {
        const userRoot = createUserRoot();
        await setEntityLastChatAsync(userRoot, 'Alice.png', 'Alice - kept');
        await setEntityLastChatAsync(userRoot, 'Alicia.png', 'Alicia - prior');

        const snapshot = await stageEntityLastChatMoveAsync(userRoot, 'Alice.png', 'Alicia.png', 'Fallback');
        expect(snapshot).toEqual({
            chatName: 'Alice - kept',
            previousOldChat: 'Alice - kept',
            previousNewChat: 'Alicia - prior',
        });
        expect(getEntityLastChat(userRoot, 'Alice.png')).toBe('Alice - kept');
        expect(getEntityLastChat(userRoot, 'Alicia.png')).toBe('Alice - kept');

        await rollbackEntityLastChatMoveAsync(userRoot, 'Alice.png', 'Alicia.png', snapshot);
        expect(getEntityLastChat(userRoot, 'Alice.png')).toBe('Alice - kept');
        expect(getEntityLastChat(userRoot, 'Alicia.png')).toBe('Alicia - prior');

        const fallbackSnapshot = await stageEntityLastChatMoveAsync(userRoot, 'Legacy.png', 'RenamedLegacy.png', 'Legacy - embedded');
        expect(fallbackSnapshot).toEqual({
            chatName: 'Legacy - embedded',
            previousOldChat: undefined,
            previousNewChat: undefined,
        });
        expect(getEntityLastChat(userRoot, 'RenamedLegacy.png')).toBe('Legacy - embedded');

        await rollbackEntityLastChatMoveAsync(userRoot, 'Legacy.png', 'RenamedLegacy.png', fallbackSnapshot);
        expect(getEntityLastChat(userRoot, 'Legacy.png')).toBeUndefined();
        expect(getEntityLastChat(userRoot, 'RenamedLegacy.png')).toBeUndefined();

        await expect(stageEntityLastChatMoveAsync(userRoot, '', 'Alicia.png')).rejects.toThrow(TypeError);
        await expect(rollbackEntityLastChatMoveAsync(userRoot, 'Alice.png', '')).rejects.toThrow(TypeError);
    });
});
