import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../../../src/util.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
process.chdir(repoRoot);
afterAll(() => process.chdir(originalWorkingDirectory));
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));

const { router: imageMetadataRouter } = await import('../../../src/endpoints/image-metadata.js');
const { router: backgroundsRouter } = await import('../../../src/endpoints/backgrounds.js');

const ROUNDS = Number(process.env.IMAGE_METADATA_RACE_ROUNDS ?? 100);
const IMAGE_COUNT = 6;
const SETTLE_TIMEOUT_MS = 3000;

// A one-pixel animated GIF. An animated image skips the Jimp decode, which does not load under Jest's VM modules.
const GIF_FIXTURE = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const imagePath = position => `backgrounds/bg-${position}.gif`;

const sleep = delayMs => new Promise(resolve => setTimeout(resolve, delayMs));

describe('the background metadata index under concurrent requests', () => {
    let baseUrl;
    let server;
    /** @type {{ root: string, backgrounds: string }} */
    let directories;
    const roots = [];

    beforeAll(async () => {
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
            request.user = { profile: { handle: 'metadata-race-user' }, directories };
            next();
        });
        app.use('/api/image-metadata', imageMetadataRouter);
        app.use('/api/backgrounds', backgroundsRouter);
        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(resolve));
        for (const root of roots) {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    async function post(route, body = {}) {
        const response = await fetch(`${baseUrl}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        expect(response.status).toBe(200);
        return response.json();
    }

    function makeFreshDataRoot() {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-metadata-race-'));
        roots.push(root);
        const backgrounds = path.join(root, 'backgrounds');
        fs.mkdirSync(backgrounds);
        for (let position = 0; position < IMAGE_COUNT; position++) {
            fs.writeFileSync(path.join(root, imagePath(position)), GIF_FIXTURE);
        }
        directories = { root, backgrounds };
    }

    async function readSettledIndex() {
        const deadline = Date.now() + SETTLE_TIMEOUT_MS;
        for (;;) {
            const index = await post('/api/image-metadata/all');
            const generated = Object.values(index.images).filter(entry => typeof entry.hash === 'string').length;
            if (generated === IMAGE_COUNT || Date.now() > deadline) {
                return index;
            }
            await sleep(10);
        }
    }

    // Spreads the starts of the requests over a few milliseconds, so that every phase of a write gets crossed by another.
    const stagger = (round, position) => sleep((round * 7 + position * 3) % 11);

    /**
     * Runs `ROUNDS` rounds, each on a fresh data root, and lists the rounds that lost an update.
     * @param {(round: number) => Promise<string[]>} runRound Sends the requests of a round and returns what the index has to hold at the end, as problems found.
     */
    async function countRoundsWithLostUpdates(runRound) {
        const failures = [];
        for (let round = 0; round < ROUNDS; round++) {
            makeFreshDataRoot();
            const problems = await runRound(round);
            if (problems.length) {
                failures.push({ round, problems });
            }
        }
        return { rounds: ROUNDS, roundsWithLostUpdates: failures.length, firstFailures: failures.slice(0, 5) };
    }

    function findProblems(index, stored, folders) {
        const problems = [];
        for (const [position, folder] of folders.entries()) {
            if (!stored.some(entry => entry.id === folder.id)) {
                problems.push(`folder ${folder.name} is gone`);
            }
            if (!index.images[imagePath(position)]?.folderIds?.includes(folder.id)) {
                problems.push(`image ${position} is not in folder ${folder.name}`);
            }
        }
        for (let position = 0; position < IMAGE_COUNT; position++) {
            const entry = index.images[imagePath(position)];
            if (typeof entry?.hash !== 'string' || typeof entry?.addedTimestamp !== 'number') {
                problems.push(`image ${position} has no generated metadata`);
            }
        }
        return problems;
    }

    // The page lists the backgrounds, which queues the metadata generation, while the Folder Manager makes a folder and
    // assigns an image to it, one request after the other as the page does.
    test('the folders of the Folder Manager survive the generation that the listing queues', async () => {
        const result = await countRoundsWithLostUpdates(async round => {
            const listing = post('/api/backgrounds/all');
            const folders = [];
            for (let position = 0; position < 3; position++) {
                await stagger(round, position);
                const folder = await post('/api/image-metadata/folders/create', { name: `folder-${round}-${position}` });
                await post('/api/image-metadata/folders/assign', { id: folder.id, paths: [imagePath(position)] });
                folders.push(folder);
            }
            await listing;
            const index = await readSettledIndex();
            return findProblems(index, await post('/api/image-metadata/folders/get'), folders);
        });

        expect(result).toEqual({ rounds: ROUNDS, roundsWithLostUpdates: 0, firstFailures: [] });
    }, 300_000);

    test('folder requests that arrive together all take effect', async () => {
        const result = await countRoundsWithLostUpdates(async round => {
            const listing = post('/api/backgrounds/all');
            const folders = await Promise.all([0, 1, 2].map(async position => {
                await stagger(round, position);
                const folder = await post('/api/image-metadata/folders/create', { name: `folder-${round}-${position}` });
                await post('/api/image-metadata/folders/assign', { id: folder.id, paths: [imagePath(position)] });
                return folder;
            }));
            await listing;
            const index = await readSettledIndex();
            return findProblems(index, await post('/api/image-metadata/folders/get'), folders);
        });

        expect(result).toEqual({ rounds: ROUNDS, roundsWithLostUpdates: 0, firstFailures: [] });
    }, 300_000);
});
