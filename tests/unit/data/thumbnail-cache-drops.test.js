import fs from 'node:fs';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { write as writeCard } from '../../../src/character-card-parser.js';
import { prepareEnvironment, SEED_PNG } from '../../support/util/hostile-file-names-harness.js';

// A route that replaces or removes an image must remove its cached thumbnail. GET /thumbnail serves the cache without
// comparing it with the original, so a thumbnail that stays shows the old picture until the cache is cleared by hand.

const CARD = JSON.stringify({ name: 'seed', spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'seed', first_mes: 'hello', extensions: {} } });
const CARD_PNG = writeCard(SEED_PNG, CARD);
const FOLDERS = ['avatars', 'backgrounds', 'characters', 'chats', 'backups', 'uploads'];
const THUMBNAIL_KINDS = { avatar: 'Avatar', bg: 'Bg', persona: 'Persona' };

describe('routes that replace or remove an image drop its thumbnail', () => {
    let environment;
    let multer;
    let express;
    let routers;
    let servers = [];
    let user;

    beforeAll(async () => {
        for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
            jest.spyOn(console, method).mockImplementation(() => {});
        }
        environment = prepareEnvironment();
        process.env.SILLYTAVERN_PERFORMANCE_USEDISKCACHE = 'false';
        await import('../../../src/fetch-patch.js');
        ({ default: express } = await import('express'));
        ({ default: multer } = await import('multer'));
        routers = {
            avatars: (await import('../../../src/endpoints/avatars.js')).router,
            backgrounds: (await import('../../../src/endpoints/backgrounds.js')).router,
            characters: (await import('../../../src/endpoints/characters.js')).router,
        };
    });

    afterAll(() => {
        environment.restore();
        jest.restoreAllMocks();
    });

    beforeEach(() => {
        const root = path.join(environment.dataRoot, `user-${Date.now()}-${Math.random().toString(16).slice(2)}`);
        const directories = { root };
        for (const folder of FOLDERS) {
            directories[folder] = path.join(root, folder);
            fs.mkdirSync(directories[folder], { recursive: true });
        }
        for (const [type, suffix] of Object.entries(THUMBNAIL_KINDS)) {
            directories[`thumbnails${suffix}`] = path.join(root, 'thumbnails', type);
            directories[`thumbnails${suffix}Mobile`] = path.join(root, 'thumbnails', type, 'mobile');
            fs.mkdirSync(directories[`thumbnails${suffix}Mobile`], { recursive: true });
        }
        user = { profile: { handle: 'thumbnail-drops' }, directories };
    });

    afterEach(async () => {
        await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
    });

    async function start(router) {
        const app = express();
        app.use(multer({ dest: user.directories.uploads }).single('avatar'));
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = user;
            next();
        });
        app.use(router);
        const server = await new Promise(resolve => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        servers.push(server);
        return `http://127.0.0.1:${server.address().port}`;
    }

    /** Puts a cached copy of a file in the desktop and the mobile folder of a thumbnail type. */
    function seedThumbnails(type, name) {
        const suffix = THUMBNAIL_KINDS[type];
        const files = [user.directories[`thumbnails${suffix}`], user.directories[`thumbnails${suffix}Mobile`]].map(folder => path.join(folder, name));
        for (const file of files) {
            fs.writeFileSync(file, 'cached');
        }
        return files;
    }

    const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const upload = (fields, name = 'new.png', content = SEED_PNG) => {
        const form = new FormData();
        for (const [key, value] of Object.entries(fields)) {
            form.append(key, value);
        }
        form.append('avatar', new Blob([content]), name);
        return { method: 'POST', body: form };
    };
    const expectGone = files => files.forEach(file => expect(fs.existsSync(file)).toBe(false));

    test('persona upload over an existing name', async () => {
        fs.writeFileSync(path.join(user.directories.avatars, 'me.png'), SEED_PNG);
        const thumbnails = seedThumbnails('persona', 'me.png');
        const baseUrl = await start(routers.avatars);

        const response = await fetch(`${baseUrl}/upload`, upload({ overwrite_name: 'me.png' }));

        expect(response.status).toBe(200);
        expectGone(thumbnails);
    });

    test('persona delete', async () => {
        fs.writeFileSync(path.join(user.directories.avatars, 'me.png'), SEED_PNG);
        const thumbnails = seedThumbnails('persona', 'me.png');
        const baseUrl = await start(routers.avatars);

        const response = await fetch(`${baseUrl}/delete`, json({ avatar: 'me.png' }));

        expect(response.status).toBe(200);
        expectGone(thumbnails);
    });

    test('background delete', async () => {
        fs.writeFileSync(path.join(user.directories.backgrounds, 'sky.png'), SEED_PNG);
        const thumbnails = seedThumbnails('bg', 'sky.png');
        const baseUrl = await start(routers.backgrounds);

        const response = await fetch(`${baseUrl}/delete`, json({ bg: 'sky.png' }));

        expect(response.status).toBe(200);
        expectGone(thumbnails);
    });

    test('background rename', async () => {
        fs.writeFileSync(path.join(user.directories.backgrounds, 'sky.png'), SEED_PNG);
        const thumbnails = seedThumbnails('bg', 'sky.png');
        const baseUrl = await start(routers.backgrounds);

        const response = await fetch(`${baseUrl}/rename`, json({ old_bg: 'sky.png', new_bg: 'sea.png' }));

        expect(response.status).toBe(200);
        expectGone(thumbnails);
    });

    test.each(['upload', 'upload-new'])('background %s', async (route) => {
        const target = path.join(user.directories.backgrounds, 'sky.png');
        if (route === 'upload') {
            fs.writeFileSync(target, 'old picture');
        }
        const thumbnails = seedThumbnails('bg', 'sky.png');
        const baseUrl = await start(routers.backgrounds);

        const response = await fetch(`${baseUrl}/${route}`, upload({}, 'sky.png'));

        expect(response.ok).toBe(true);
        expectGone(thumbnails);
    });

    test('character delete', async () => {
        fs.writeFileSync(path.join(user.directories.characters, 'seed.png'), CARD_PNG);
        const thumbnails = seedThumbnails('avatar', 'seed.png');
        const baseUrl = await start(routers.characters);

        const response = await fetch(`${baseUrl}/delete`, json({ avatar_url: 'seed.png' }));

        expect(response.status).toBe(200);
        expectGone(thumbnails);
    });

    test('character edit that carries a new picture', async () => {
        fs.writeFileSync(path.join(user.directories.characters, 'seed.png'), CARD_PNG);
        const thumbnails = seedThumbnails('avatar', 'seed.png');
        const baseUrl = await start(routers.characters);

        const response = await fetch(`${baseUrl}/edit`, upload({ avatar_url: 'seed.png', ch_name: 'seed', first_mes: 'hello again' }));

        expect(response.status).toBe(200);
        expectGone(thumbnails);
    });

    test('character avatar edit', async () => {
        fs.writeFileSync(path.join(user.directories.characters, 'seed.png'), CARD_PNG);
        const thumbnails = seedThumbnails('avatar', 'seed.png');
        const baseUrl = await start(routers.characters);

        const response = await fetch(`${baseUrl}/edit-avatar`, upload({ avatar_url: 'seed.png' }));

        expect(response.status).toBe(200);
        expectGone(thumbnails);
    });

    test('character import that replaces a card', async () => {
        fs.writeFileSync(path.join(user.directories.characters, 'seed.png'), CARD_PNG);
        const thumbnails = seedThumbnails('avatar', 'seed.png');
        const baseUrl = await start(routers.characters);

        const response = await fetch(`${baseUrl}/import`, upload({ file_type: 'png', preserved_name: 'seed' }, 'card.png', CARD_PNG));

        expect(response.status).toBe(200);
        expectGone(thumbnails);
    });
});
