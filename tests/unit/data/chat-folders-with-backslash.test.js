import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';

import { write as writeCard } from '../../../src/character-card-parser.js';
import { diffTrees, hashTree, prepareEnvironment, SEED_PNG, USER_HANDLE } from '../../support/util/hostile-file-names-harness.js';

// A backslash is an ordinary character of a file name on Linux and macOS, and a separator on Windows.
const backslashSeparates = process.platform === 'win32';
const describePosix = backslashSeparates ? describe.skip : describe;

const AVATAR = 'back\\slash.png';
const FOLDER = 'back\\slash';
const CHAT = 'Hello - 2026';
const chatLines = (text = 'hello') => [
    { user_name: 'user', character_name: 'backslash', create_date: '2026-01-01', chat_metadata: {} },
    { name: 'backslash', mes: text, is_user: false, send_date: '2026-01-01' },
];
const toJsonl = records => `${records.map(record => JSON.stringify(record)).join('\n')}\n`;

describe('the chats of a card whose file name holds a backslash', () => {
    /** @type {{ restore: () => void, dataRoot: string }} */
    let environment;
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;
    /** @type {any} */
    let directories;


    beforeAll(async () => {
        for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
            jest.spyOn(console, method).mockImplementation(() => {});
        }
        environment = prepareEnvironment();
        await import('../../../src/fetch-patch.js');
        const { getUserDirectories } = await import('../../../src/users.js');
        const { router: charactersRouter } = await import('../../../src/endpoints/characters.js');
        const { router: chatsRouter } = await import('../../../src/endpoints/chats.js');
        directories = getUserDirectories(USER_HANDLE);
        for (const directory of Object.values(directories)) {
            fs.mkdirSync(directory, { recursive: true });
        }

        const app = express();
        app.use(express.json({ limit: '10mb' }));
        app.use((request, _response, next) => {
            request.user = { profile: { handle: USER_HANDLE, name: 'tester', admin: true }, directories };
            next();
        });
        app.use('/api/characters', charactersRouter);
        app.use('/api/chats', chatsRouter);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server?.close(resolve));
        environment?.restore();
        jest.restoreAllMocks();
    });

    const seed = () => {
        for (const directory of [directories.characters, directories.chats, directories.backups]) {
            fs.rmSync(directory, { recursive: true, force: true });
            fs.mkdirSync(directory, { recursive: true });
        }
        if (backslashSeparates) {
            return;
        }
        const card = JSON.stringify({ name: 'backslash', spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'backslash', first_mes: 'hello', extensions: {} } });
        fs.writeFileSync(path.join(directories.characters, AVATAR), writeCard(SEED_PNG, card));
        fs.mkdirSync(path.join(directories.chats, FOLDER));
        fs.writeFileSync(path.join(directories.chats, FOLDER, `${CHAT}.jsonl`), toJsonl(chatLines()));
    };

    beforeEach(seed);
    afterEach(() => jest.useRealTimers());

    const post = (route, body) => fetch(`${baseUrl}/api${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const folderFile = (name = `${CHAT}.jsonl`) => path.join(directories.chats, FOLDER, name);

    describePosix('on Linux and macOS', () => {
        test('the card list counts its chats', async () => {
            const response = await post('/characters/all', {});
            const cards = /** @type {any[]} */ (await response.json());
            const card = cards.find(entry => entry.avatar === AVATAR);

            expect(response.status).toBe(200);
            expect(card?.chat_size).toBeGreaterThan(0);
        });

        test('the chat list shows its chats', async () => {
            const response = await post('/characters/chats', { avatar_url: AVATAR });
            const chats = /** @type {any[]} */ (await response.json());

            expect(response.status).toBe(200);
            expect(chats.map(chat => chat.file_name)).toEqual([`${CHAT}.jsonl`]);
        });

        test('a chat opens', async () => {
            const response = await post('/chats/get', { avatar_url: AVATAR, file_name: CHAT });
            const records = /** @type {any[]} */ (await response.json());

            expect(response.status).toBe(200);
            expect(records.map(record => record.mes)).toEqual([undefined, 'hello']);
        });

        test('a chat saves into the folder of the card', async () => {
            const response = await post('/chats/save', { avatar_url: AVATAR, file_name: 'second', chat: chatLines('saved'), force: true });

            expect(response.status).toBe(200);
            expect(fs.readFileSync(folderFile('second.jsonl'), 'utf8')).toContain('saved');
            expect(fs.readdirSync(directories.chats)).toEqual([FOLDER]);
        });

        test('a chat renames inside the folder of the card', async () => {
            const response = await post('/chats/rename', { avatar_url: AVATAR, original_file: `${CHAT}.jsonl`, renamed_file: 'renamed.jsonl' });

            expect(response.status).toBe(200);
            expect(fs.readdirSync(path.join(directories.chats, FOLDER))).toEqual(['renamed.jsonl']);
        });

        test('a chat deletes from the folder of the card', async () => {
            const response = await post('/chats/delete', { avatar_url: AVATAR, chatfile: `${CHAT}.jsonl` });

            expect(response.status).toBe(200);
            expect(fs.existsSync(folderFile())).toBe(false);
        });

        test('a chat exports from the folder of the card', async () => {
            const response = await post('/chats/export', { avatar_url: AVATAR, file: `${CHAT}.jsonl`, format: 'jsonl', exportfilename: 'out.jsonl' });

            expect(response.status).toBe(200);
            expect(JSON.stringify(await response.json())).toContain('hello');
        });

        test('the chat search finds the chat of the card', async () => {
            const response = await post('/chats/search', { avatar_url: AVATAR, query: 'hello' });
            const found = /** @type {any[]} */ (await response.json());

            expect(response.status).toBe(200);
            expect(found.map(chat => chat.file_name)).toEqual([CHAT]);
        });

        test('renaming the card moves its chats to the new folder', async () => {
            const response = await post('/characters/rename', { avatar_url: AVATAR, new_name: 'renamed card' });

            expect(response.status).toBe(200);
            expect(fs.existsSync(path.join(directories.chats, 'renamed card', `${CHAT}.jsonl`))).toBe(true);
            expect(fs.existsSync(path.join(directories.chats, FOLDER))).toBe(false);
        });

        test('deleting the card with its chats removes the folder', async () => {
            const response = await post('/characters/delete', { avatar_url: AVATAR, delete_chats: true });

            expect(response.status).toBe(200);
            expect(fs.existsSync(path.join(directories.chats, FOLDER))).toBe(false);
        });

        // These names read as a climb out of the folder on Windows. Here each is one ordinary name, so a request lands in a
        // direct child of the chats folder and nothing outside the account's folders changes.
        test.each([
            ['/chats/save', { file_name: 'x', chat: chatLines(), force: true }],
            ['/chats/get', { file_name: 'x' }],
            ['/chats/delete', { chatfile: 'x.jsonl' }],
            ['/chats/rename', { original_file: 'x.jsonl', renamed_file: 'y.jsonl' }],
            ['/chats/search', { query: 'hello' }],
            ['/characters/chats', {}],
        ])('%s with a name of backslashes and dots stays inside the chats folder', async (route, fixed) => {
            const outside = path.join(environment.dataRoot, 'outside');
            fs.mkdirSync(outside, { recursive: true });
            fs.writeFileSync(path.join(outside, 'x.jsonl'), toJsonl(chatLines('outside')));
            const outsideBefore = hashTree(environment.dataRoot);
            const userBefore = hashTree(directories.root);

            for (const name of ['..\\..\\x', 'a\\..', '\\', '..\\..\\outside\\x', '.\\.']) {
                const response = await post(route, { ...fixed, avatar_url: `${name}.png` });
                expect(response.status).toBeLessThan(500);
                expect(await response.text()).not.toContain('outside');
            }

            const userChanges = diffTrees(userBefore, hashTree(directories.root));
            expect(userChanges.filter(change => !change.startsWith('chats/') && !change.startsWith('backups/'))).toEqual([]);
            const outsideChanges = diffTrees(outsideBefore, hashTree(environment.dataRoot)).filter(change => !change.startsWith(path.relative(environment.dataRoot, directories.root).replaceAll(path.sep, '/')));
            expect(outsideChanges).toEqual([]);
            for (const entry of fs.readdirSync(directories.chats)) {
                expect(path.dirname(path.join(directories.chats, entry))).toBe(directories.chats);
            }
        });
    });

    describe('where a backslash separates paths', () => {
        const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
        beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32', configurable: true }));
        afterEach(() => Object.defineProperty(process, 'platform', /** @type {PropertyDescriptor} */ (originalPlatform)));

        test.each([
            ['/chats/save', { file_name: 'x', chat: chatLines(), force: true }],
            ['/chats/get', { file_name: CHAT }],
            ['/chats/delete', { chatfile: `${CHAT}.jsonl` }],
            ['/chats/rename', { original_file: `${CHAT}.jsonl`, renamed_file: 'y.jsonl' }],
            ['/chats/search', { query: 'hello' }],
            ['/chats/export', { file: `${CHAT}.jsonl`, format: 'jsonl' }],
            ['/characters/chats', {}],
        ])('%s refuses the name of such a card, and any other name that holds a backslash', async (route, fixed) => {
            const before = hashTree(directories.root);

            for (const name of [AVATAR, '..\\..\\x.png', 'a\\...png', '\\.png']) {
                const response = await post(route, { ...fixed, avatar_url: name });
                expect(response.status).toBeGreaterThanOrEqual(400);
                expect(response.status).toBeLessThan(500);
            }

            expect(diffTrees(before, hashTree(directories.root))).toEqual([]);
        });
    });
});
