import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import multer from 'multer';

import '../../../src/fetch-patch.js';
import { DEFAULT_USER } from '../../../src/constants.js';
import { createUploadStorage } from '../../../src/middleware/uploadStorage.js';
import multerMonkeyPatch from '../../../src/middleware/multerMonkeyPatch.js';
import { setConfigFilePath } from '../../../src/util.js';
import { createCardPng, createV2Card } from '../../support/util/card-corpus.js';
import { MODULE_RELOAD_TIMEOUT_MS } from '../../support/util/module-reload-timeout.js';
import {
    DISABLED_MEMBER,
    MEMBER,
    OPEN_MEMBER,
    lastLoggedCode,
    readReply,
    startAccountServer,
} from '../../support/util/user-account-harness.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REQUEST_TIMEOUT_MS = 10_000;
const CARD_BYTES = createCardPng(createV2Card());
const CHAT_CONTENT = `${JSON.stringify({ user_name: 'User', character_name: 'Seed', create_date: '2026-01-01', chat_metadata: {} })}\n${JSON.stringify({ name: 'Seed', mes: 'secret sentinel text', is_user: false, send_date: '2026-01-01' })}\n`;

describe('character and chat dot-stem path containment and create content type', () => {
    let originalCwd;
    let originalDiskCache;
    let getPngName;
    let server;
    let baseUrl;
    let tempRoot;
    let directories;
    let uploadMiddleware;

    beforeAll(async () => {
        originalCwd = process.cwd();
        originalDiskCache = process.env.SILLYTAVERN_PERFORMANCE_USEDISKCACHE;
        process.env.SILLYTAVERN_PERFORMANCE_USEDISKCACHE = 'false';
        process.chdir(repoRoot);
        setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

        const charactersModule = await import('../../../src/endpoints/characters.js');
        const chatsModule = await import('../../../src/endpoints/chats.js');
        getPngName = charactersModule.getPngName;

        const app = express();
        app.use(express.json({ limit: '10mb' }));
        app.use(express.urlencoded({ extended: true, limit: '10mb' }));
        app.use((request, _response, next) => {
            request.user = {
                profile: { handle: 'security-test-user', name: 'Tester', admin: true },
                directories,
            };
            next();
        });
        app.use((request, response, next) => uploadMiddleware(request, response, next));
        app.use(multerMonkeyPatch);
        app.use('/api/characters', charactersModule.router);
        app.use('/api/chats', chatsModule.router);

        server = await new Promise(resolve => {
            const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(() => {
        for (const method of ['debug', 'error', 'info', 'log', 'warn']) {
            jest.spyOn(console, method).mockImplementation(() => {});
        }
        tempRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'sillybunny-sec-paths-'));
        directories = {
            root: tempRoot,
            backups: path.join(tempRoot, 'backups'),
            characters: path.join(tempRoot, 'characters'),
            chats: path.join(tempRoot, 'chats'),
            groupChats: path.join(tempRoot, 'group chats'),
            groups: path.join(tempRoot, 'groups'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
            userImages: path.join(tempRoot, 'user', 'images'),
            worlds: path.join(tempRoot, 'worlds'),
        };
        for (const dir of Object.values(directories)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        uploadMiddleware = multer({ storage: createUploadStorage(path.join(tempRoot, '_uploads')) }).single('avatar');

        fs.writeFileSync(path.join(tempRoot, 'settings.json'), '{"sentinel":true}');
        fs.writeFileSync(path.join(tempRoot, 'root-leak.jsonl'), CHAT_CONTENT);
        fs.writeFileSync(path.join(directories.chats, 'chats-root-leak.jsonl'), CHAT_CONTENT);
        fs.writeFileSync(path.join(directories.characters, 'seed.png'), CARD_BYTES);
        fs.mkdirSync(path.join(directories.chats, 'seed'), { recursive: true });
        fs.writeFileSync(path.join(directories.chats, 'seed', 'seed.jsonl'), CHAT_CONTENT);
    });

    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5 });
    });

    afterAll(async () => {
        server.closeAllConnections();
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        if (originalDiskCache === undefined) {
            delete process.env.SILLYTAVERN_PERFORMANCE_USEDISKCACHE;
        } else {
            process.env.SILLYTAVERN_PERFORMANCE_USEDISKCACHE = originalDiskCache;
        }
        process.chdir(originalCwd);
    });

    async function postJson(route, body) {
        const response = await fetch(`${baseUrl}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const text = await response.text();
        return {
            status: response.status,
            contentType: response.headers.get('content-type') ?? '',
            text,
        };
    }

    async function postMultipart(route, fields, file) {
        const form = new FormData();
        for (const [key, value] of Object.entries(fields)) {
            form.append(key, value);
        }
        if (file) {
            form.append('avatar', new Blob([file.content], { type: file.type }), file.name);
        }
        const response = await fetch(`${baseUrl}${route}`, {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const text = await response.text();
        return {
            status: response.status,
            contentType: response.headers.get('content-type') ?? '',
            text,
        };
    }

    test.each([
        ['...png', 'character'],
        ['..png', 'character'],
        ['...png.png', 'character'],
        ['....png', 'character'],
        [' .png', 'character'],
        ['foo..png', 'foo_'],
        ['foo .png', 'foo_'],
    ])('getPngName(%j) falls back or re-sanitises safely to %j', (input, expected) => {
        expect(getPngName(input, directories)).toBe(expected);
    });

    test.each(['...png', '..png'])('POST /api/characters/create with ch_name %j writes under characters/ and chats/ and replies text/plain', async (chName) => {
        const reply = await postJson('/api/characters/create', { ch_name: chName });

        expect(reply.status).toBe(200);
        expect(reply.contentType).toMatch(/^text\/plain\b/i);
        expect(reply.text).toBe('character.png');
        expect(fs.existsSync(path.join(directories.characters, 'character.png'))).toBe(true);
        expect(fs.existsSync(path.join(directories.chats, 'character'))).toBe(true);
        expect(fs.readFileSync(path.join(tempRoot, 'settings.json'), 'utf8')).toBe('{"sentinel":true}');
    });

    test('POST /api/characters/create with an uploaded avatar replies text/plain', async () => {
        const reply = await postMultipart('/api/characters/create', { ch_name: 'Alice' }, {
            name: 'avatar.png',
            type: 'image/png',
            content: CARD_BYTES,
        });

        expect(reply.status).toBe(200);
        expect(reply.contentType).toMatch(/^text\/plain\b/i);
        expect(reply.text).toBe('Alice.png');
    });

    test.each(['...png', '..png', '.png', '..', '.'])('POST /api/characters/create rejects hostile file_name %j with 400 and writes nothing', async (fileName) => {
        const reply = await postJson('/api/characters/create', { ch_name: 'Created', file_name: fileName });

        expect(reply.status).toBe(400);
        expect(fs.readdirSync(directories.characters)).toEqual(['seed.png']);
        expect(fs.readdirSync(directories.chats).sort()).toEqual(['chats-root-leak.jsonl', 'seed']);
    });

    test.each(['...png', '..png', '.png', '..', '.'])('POST /api/characters/rename rejects avatar_url %j with 400 without touching userRoot or chats', async (avatarUrl) => {
        const reply = await postJson('/api/characters/rename', { avatar_url: avatarUrl, new_name: 'Renamed' });

        expect(reply.status).toBe(400);
        expect(fs.readFileSync(path.join(tempRoot, 'settings.json'), 'utf8')).toBe('{"sentinel":true}');
        expect(fs.existsSync(path.join(directories.characters, 'seed.png'))).toBe(true);
        expect(fs.existsSync(path.join(directories.chats, 'seed', 'seed.jsonl'))).toBe(true);
        expect(fs.existsSync(path.join(directories.chats, 'Renamed'))).toBe(false);
    });

    test.each(['...png', '..png'])('POST /api/characters/rename with new_name %j renames safely inside characters/ and chats/', async (newName) => {
        const reply = await postJson('/api/characters/rename', { avatar_url: 'seed.png', new_name: newName });

        expect(reply.status).toBe(200);
        expect(JSON.parse(reply.text)).toEqual({ avatar: 'character.png' });
        expect(fs.existsSync(path.join(directories.characters, 'character.png'))).toBe(true);
        expect(fs.existsSync(path.join(directories.chats, 'character', 'seed.jsonl'))).toBe(true);
        expect(fs.readFileSync(path.join(tempRoot, 'settings.json'), 'utf8')).toBe('{"sentinel":true}');
    });

    test.each(['...png', '..png', '..', '.'])('POST /api/characters/get and /chats reject %j with 400', async (avatarUrl) => {
        const getReply = await postJson('/api/characters/get', { avatar_url: avatarUrl });
        const chatsReply = await postJson('/api/characters/chats', { avatar_url: avatarUrl });

        expect(getReply.status).toBe(400);
        expect(chatsReply.status).toBe(400);
        expect(chatsReply.text).not.toContain('root-leak');
        expect(chatsReply.text).not.toContain('chats-root-leak');
    });

    test.each(['..', '.', '...png', '..png', '.png', ''])('POST /api/chats/search rejects avatar_url %j with 400 and never reads userRoot or chats root', async (avatarUrl) => {
        const reply = await postJson('/api/chats/search', { avatar_url: avatarUrl, query: 'sentinel' });

        expect(reply.status).toBe(400);
        expect(reply.text).not.toContain('root-leak');
        expect(reply.text).not.toContain('chats-root-leak');
    });

    test('POST /api/chats/search returns matching chats for a valid character avatar_url', async () => {
        const reply = await postJson('/api/chats/search', { avatar_url: 'seed.png', query: 'sentinel' });

        expect(reply.status).toBe(200);
        expect(JSON.parse(reply.text).map(entry => entry.file_name)).toEqual(['seed']);
    });

    test.each(['..', '.', '...png', '..png', '.png'])('POST /api/chats/import rejects avatar_url %j with 400 and writes nothing', async (avatarUrl) => {
        const beforeChats = fs.readdirSync(directories.chats).sort();
        const reply = await postMultipart('/api/chats/import', {
            avatar_url: avatarUrl,
            file_type: 'jsonl',
            character_name: 'Seed',
            user_name: 'User',
        }, {
            name: 'import.jsonl',
            type: 'application/octet-stream',
            content: Buffer.from(CHAT_CONTENT),
        });

        expect(reply.status).toBe(400);
        expect(fs.readdirSync(directories.chats).sort()).toEqual(beforeChats);
    });

    test.each(['..', '.', '...png', '..png'])('POST /api/chats/save, /get, /rename, /delete, and /export reject avatar_url %j with 400', async (avatarUrl) => {
        const saveReply = await postJson('/api/chats/save', {
            avatar_url: avatarUrl,
            file_name: 'new-chat',
            chat: [{ user_name: 'User', character_name: 'Seed', chat_metadata: {} }],
        });
        const getReply = await postJson('/api/chats/get', { avatar_url: avatarUrl, file_name: 'chats-root-leak' });
        const renameReply = await postJson('/api/chats/rename', { avatar_url: avatarUrl, original_file: 'chats-root-leak.jsonl', renamed_file: 'moved.jsonl' });
        const deleteReply = await postJson('/api/chats/delete', { avatar_url: avatarUrl, chatfile: 'chats-root-leak.jsonl' });
        const exportReply = await postJson('/api/chats/export', { avatar_url: avatarUrl, file: 'chats-root-leak.jsonl', format: 'txt', is_group: false });

        expect(saveReply.status).toBe(400);
        expect(getReply.status).toBe(400);
        expect(renameReply.status).toBe(400);
        expect(deleteReply.status).toBe(400);
        expect(exportReply.status).toBe(400);
        expect(fs.existsSync(path.join(directories.chats, 'chats-root-leak.jsonl'))).toBe(true);
    });

    test('dotted card names save, load, rename, and delete under one consistent chat directory', async () => {
        const dottedAvatar = 'Alice.png.backup.png';
        fs.writeFileSync(path.join(directories.characters, dottedAvatar), CARD_BYTES);
        const expectedDir = path.join(directories.chats, 'Alice.backup.png');
        const splitDir = path.join(directories.chats, 'Alice.png.backup');

        const saveReply = await postJson('/api/chats/save', {
            avatar_url: dottedAvatar,
            file_name: 'dotted-chat',
            chat: [
                { user_name: 'User', character_name: 'Alice', create_date: '2026-01-01', chat_metadata: {} },
                { name: 'Alice', mes: 'dotted hello', is_user: false, send_date: '2026-01-01' },
            ],
        });
        expect(saveReply.status).toBe(200);
        expect(fs.existsSync(path.join(expectedDir, 'dotted-chat.jsonl'))).toBe(true);
        expect(fs.existsSync(splitDir)).toBe(false);

        const getReply = await postJson('/api/chats/get', {
            avatar_url: dottedAvatar,
            file_name: 'dotted-chat',
        });
        expect(getReply.status).toBe(200);
        expect(JSON.parse(getReply.text)).toHaveLength(2);
        expect(fs.existsSync(splitDir)).toBe(false);

        const renameReply = await postJson('/api/chats/rename', {
            avatar_url: dottedAvatar,
            original_file: 'dotted-chat.jsonl',
            renamed_file: 'dotted-renamed.jsonl',
        });
        expect(renameReply.status).toBe(200);
        expect(fs.existsSync(path.join(expectedDir, 'dotted-renamed.jsonl'))).toBe(true);

        const deleteReply = await postJson('/api/chats/delete', {
            avatar_url: dottedAvatar,
            chatfile: 'dotted-renamed.jsonl',
        });
        expect(deleteReply.status).toBe(200);
        expect(fs.existsSync(path.join(expectedDir, 'dotted-renamed.jsonl'))).toBe(false);
        expect(fs.existsSync(splitDir)).toBe(false);
    });

    test.each([
        ['Dr.PNG Special.png', 'Dr.PNG Special'],
        ['Dr.Png Special.png', 'Dr.Png Special'],
        ['x.Png.png', 'x.Png'],
    ])('a card file named %j lists and reads its chat from the folder %j', async (avatar, folder) => {
        fs.writeFileSync(path.join(directories.characters, avatar), CARD_BYTES);
        fs.mkdirSync(path.join(directories.chats, folder), { recursive: true });
        fs.writeFileSync(path.join(directories.chats, folder, 'c1.jsonl'), CHAT_CONTENT);

        const listReply = await postJson('/api/characters/chats', { avatar_url: avatar, simple: true });
        expect(listReply.status).toBe(200);
        expect(JSON.parse(listReply.text).map(entry => entry.file_name)).toEqual(['c1.jsonl']);

        const getReply = await postJson('/api/chats/get', { avatar_url: avatar, file_name: 'c1' });
        expect(getReply.status).toBe(200);
        expect(JSON.parse(getReply.text)).toHaveLength(2);

        const saveReply = await postJson('/api/chats/save', {
            avatar_url: avatar,
            file_name: 'c2',
            chat: [
                { user_name: 'User', character_name: 'Seed', create_date: '2026-01-01', chat_metadata: {} },
                { name: 'Seed', mes: 'saved', is_user: false, send_date: '2026-01-01' },
            ],
        });
        expect(saveReply.status).toBe(200);
        expect(fs.existsSync(path.join(directories.chats, folder, 'c2.jsonl'))).toBe(true);
        expect(fs.readdirSync(directories.chats).sort()).toEqual(['chats-root-leak.jsonl', folder, 'seed'].sort());
    });

    test('creating and renaming dotted card names keeps character chats discoverable under one folder', async () => {
        const createForm = new FormData();
        createForm.set('ch_name', 'Carol.png.backup');
        const createReply = await fetch(`${baseUrl}/api/characters/create`, {
            method: 'POST',
            body: createForm,
        });
        expect(createReply.status).toBe(200);
        expect(await createReply.text()).toBe('Carol.png.backup.png');
        expect(fs.existsSync(path.join(directories.chats, 'Carol.backup.png'))).toBe(true);
        expect(fs.existsSync(path.join(directories.chats, 'Carol.backup'))).toBe(false);

        const renameReply = await postJson('/api/characters/rename', {
            avatar_url: 'seed.png',
            new_name: 'Bob.png.backup',
        });
        expect(renameReply.status).toBe(200);
        expect(JSON.parse(renameReply.text)).toEqual({ avatar: 'Bob.png.backup.png' });
        expect(fs.existsSync(path.join(directories.chats, 'Bob.backup.png', 'seed.jsonl'))).toBe(true);
        expect(fs.existsSync(path.join(directories.chats, 'Bob.backup'))).toBe(false);

        const chatsListReply = await postJson('/api/characters/chats', {
            avatar_url: 'Bob.png.backup.png',
            simple: true,
        });
        expect(chatsListReply.status).toBe(200);
        expect(JSON.parse(chatsListReply.text)).toEqual(
            expect.arrayContaining([expect.objectContaining({ file_name: 'seed.jsonl' })]),
        );

        const chatGetReply = await postJson('/api/chats/get', {
            avatar_url: 'Bob.png.backup.png',
            file_name: 'seed',
        });
        expect(chatGetReply.status).toBe(200);
        expect(JSON.parse(chatGetReply.text)).toHaveLength(2);
    });

    test('POST /api/characters/create with a .png file_name returns the exact written filename and import preserved_name does not alias .png.png onto another card', async () => {
        for (const explicitFileName of ['Explicit.png', 'Upper.PNG']) {
            const createReply = await postJson('/api/characters/create', {
                ch_name: 'Explicit',
                file_name: explicitFileName,
            });
            expect(createReply.status).toBe(200);
            expect(createReply.text).toBe(explicitFileName);
            expect(fs.existsSync(path.join(directories.characters, explicitFileName))).toBe(true);
            expect(fs.existsSync(path.join(directories.characters, `${explicitFileName}.png`))).toBe(false);
        }

        const originalSeedBytes = fs.readFileSync(path.join(directories.characters, 'seed.png'));
        const importForm = new FormData();
        importForm.set('file_type', 'json');
        importForm.set('preserved_name', 'seed.png.png');
        importForm.set('avatar', new Blob([JSON.stringify({
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: { name: 'ReplacementCard', description: 'should not overwrite seed.png', first_mes: 'hi' },
        })], { type: 'application/json' }), 'replacement.json');

        const importReply = await fetch(`${baseUrl}/api/characters/import`, {
            method: 'POST',
            body: importForm,
        });
        expect(importReply.status).toBe(200);
        const imported = await importReply.json();
        expect(imported.file_name).not.toBe('seed.png');
        expect(imported.file_name).not.toBe('seed');
        expect(fs.readFileSync(path.join(directories.characters, 'seed.png')).equals(originalSeedBytes)).toBe(true);
    });
});

describe('account rate limits and admin slugify', () => {
    const MAX_ATTEMPTS = 5;
    let harness;
    let nextAddress = 10;
    const ownAddress = () => `198.51.100.${nextAddress++}`;

    beforeAll(async () => {
        harness = await startAccountServer();
    }, MODULE_RELOAD_TIMEOUT_MS);

    beforeEach(() => harness.reset());

    afterAll(async () => {
        await harness.close();
    });

    test('POST /api/users/recover-step2 rate-limits repeated unknown-handle probes', async () => {
        const client = harness.client(ownAddress());
        const statuses = [];
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            const response = await client.post('/api/users/recover-step2', { handle: `unknown-${attempt}`, code: '000000' });
            statuses.push((await readReply(response)).status);
        }
        const limited = await client.post('/api/users/recover-step2', { handle: 'unknown-final', code: '000000' });
        const limitedBody = await readReply(limited);

        expect(statuses).toEqual(Array(MAX_ATTEMPTS).fill(404));
        expect(limitedBody.status).toBe(429);
        expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    });

    test('POST /api/users/recover-step2 rate-limits repeated disabled-handle probes', async () => {
        const client = harness.client(ownAddress());
        const statuses = [];
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            const response = await client.post('/api/users/recover-step2', { handle: DISABLED_MEMBER.handle, code: '000000' });
            statuses.push((await readReply(response)).status);
        }
        const limited = await client.post('/api/users/recover-step2', { handle: DISABLED_MEMBER.handle, code: '000000' });
        const limitedBody = await readReply(limited);

        expect(statuses).toEqual(Array(MAX_ATTEMPTS).fill(403));
        expect(limitedBody.status).toBe(429);
        expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    });

    test('POST /api/users/recover-step2 blocks valid recovery after exhausting points with unknown-handle probes', async () => {
        const issuer = harness.client(ownAddress());
        const step1 = await issuer.post('/api/users/recover-step1', { handle: MEMBER.handle });
        expect(step1.status).toBe(204);
        const code = lastLoggedCode();

        const prober = harness.client(ownAddress());
        for (let attempt = 0; attempt < MAX_ATTEMPTS + 1; attempt++) {
            await readReply(await prober.post('/api/users/recover-step2', { handle: 'no-such-user', code: '000000' }));
        }
        const blocked = await prober.post('/api/users/recover-step2', { handle: MEMBER.handle, code, newPassword: 'new-password' });
        expect((await readReply(blocked)).status).toBe(429);
    });

    test('POST /api/users/recover-step2 locks out after exactly MAX_ATTEMPTS probes, and not before', async () => {
        const issuer = harness.client(ownAddress());
        expect((await issuer.post('/api/users/recover-step1', { handle: MEMBER.handle })).status).toBe(204);
        const code = lastLoggedCode();

        const lockedOut = harness.client(ownAddress());
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            await readReply(await lockedOut.post('/api/users/recover-step2', { handle: 'no-such-user', code: '000000' }));
        }
        const afterMaxAttempts = await lockedOut.post('/api/users/recover-step2', { handle: MEMBER.handle, code, newPassword: 'new-password' });

        const oneAttemptLeft = harness.client(ownAddress());
        for (let attempt = 0; attempt < MAX_ATTEMPTS - 1; attempt++) {
            await readReply(await oneAttemptLeft.post('/api/users/recover-step2', { handle: 'no-such-user', code: '000000' }));
        }
        const lastAllowed = await oneAttemptLeft.post('/api/users/recover-step2', { handle: MEMBER.handle, code, newPassword: 'new-password' });

        expect((await readReply(afterMaxAttempts)).status).toBe(429);
        expect((await readReply(lastAllowed)).status).toBe(204);
    });

    test('POST /api/users/reset-step2 and /reset-step1 lock out immediately after MAX_ATTEMPTS wrong codes even for the right code', async () => {
        const client = await harness.loginAs(OPEN_MEMBER, ownAddress());
        expect((await client.post('/api/users/reset-step1')).status).toBe(204);
        const code = lastLoggedCode();
        const wrongCode = code === '000000' ? '000001' : '000000';

        const failures = [];
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            const response = await client.post('/api/users/reset-step2', { code: wrongCode });
            failures.push((await readReply(response)).status);
        }

        const sixthWithRightCode = await client.post('/api/users/reset-step2', { code });
        const step1WhileLocked = await client.post('/api/users/reset-step1');

        expect(failures).toEqual(Array(MAX_ATTEMPTS).fill(400));
        expect((await readReply(sixthWithRightCode)).status).toBe(429);
        expect(Number(sixthWithRightCode.headers.get('retry-after'))).toBeGreaterThan(0);
        expect((await readReply(step1WhileLocked)).status).toBe(429);
    });

    test('POST /api/users/slugify trims leading and trailing hyphens cleanly in linear time', async () => {
        const admin = await harness.loginAs(DEFAULT_USER, ownAddress());
        const cases = [
            ['---Hello---World---', 'hello-world'],
            ['!!!', ''],
            ['---', ''],
            ['  Ünï/Çödé  Näme! ', 'uni-code-name'],
            [`${'-'.repeat(25_000)}abc${'-'.repeat(25_000)}`, 'abc'],
        ];

        for (const [text, expected] of cases) {
            const reply = await readReply(await admin.post('/api/users/slugify', { text }));
            expect(reply).toEqual({ status: 200, body: expected });
        }
    });
});
