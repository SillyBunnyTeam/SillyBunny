import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import express from 'express';

import { write as writeCard } from '../../../src/character-card-parser.js';
import { prepareEnvironment, SEED_PNG, USER_HANDLE } from '../../support/util/hostile-file-names-harness.js';

// A Linux file name can hold a backslash, and a card copied in by hand keeps it. Windows cannot create such a file.
const describeWhereNamesAllowed = process.platform === 'win32' ? describe.skip : describe;

describeWhereNamesAllowed('a character card whose file name holds a backslash', () => {
    const AVATAR = 'back\\slash.png';
    /** @type {{ restore: () => void }} */
    let environment;
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;

    beforeAll(async () => {
        for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
            jest.spyOn(console, method).mockImplementation(() => {});
        }
        environment = prepareEnvironment();
        await import('../../../src/fetch-patch.js');
        const { getUserDirectories } = await import('../../../src/users.js');
        const { router } = await import('../../../src/endpoints/characters.js');
        const directories = getUserDirectories(USER_HANDLE);
        for (const directory of Object.values(directories)) {
            fs.mkdirSync(directory, { recursive: true });
        }
        const card = JSON.stringify({ name: 'backslash', spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'backslash', first_mes: 'hello', extensions: {} } });
        fs.writeFileSync(path.join(directories.characters, AVATAR), writeCard(SEED_PNG, card));


        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = { profile: { handle: USER_HANDLE, name: 'tester', admin: true }, directories };
            next();
        });
        app.use('/api/characters', router);
        server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server?.close(resolve));
        environment?.restore();
        jest.restoreAllMocks();
    });

    const post = (route, body) => fetch(`${baseUrl}/api/characters${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });

    test('is listed', async () => {
        const response = await post('/all', {});
        const cards = /** @type {any[]} */ (await response.json());

        expect(response.status).toBe(200);
        expect(cards.map(card => card.avatar)).toContain(AVATAR);
    });

    test('opens', async () => {
        const response = await post('/get', { avatar_url: AVATAR });
        const card = /** @type {any} */ (await response.json());

        expect(response.status).toBe(200);
        expect(card.name).toBe('backslash');
    });

    test.each([
        ['/get', { avatar_url: 'missing\\card.png' }],
        ['/get', { avatar_url: '..\\x.png' }],
        ['/edit-attribute', { avatar_url: 'missing\\card.png', ch_name: 'edited', field: 'name', value: 'edited' }],
    ])('stays refused for a name that no card file has: %s %j', async (route, body) => {
        const response = await post(route, body);

        expect(response.status).toBe(400);
    });
});
