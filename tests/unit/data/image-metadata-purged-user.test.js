import { afterAll, afterEach, describe, expect, jest, test } from '@jest/globals';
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

const { getOrGenerateMetadataBatch, queueMetadataGeneration } = await import('../../../src/endpoints/image-metadata.js');
const { lockFileAsync } = await import('../../../src/file-lock.js');

// A one-pixel animated GIF. An animated image skips the Jimp decode, which does not load under Jest's VM modules.
const GIF_FIXTURE = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const BACKGROUND = path.join('backgrounds', 'bg-0.gif');
const DECODE_SETTLE_MS = 300;

const sleep = delayMs => new Promise(resolve => setTimeout(resolve, delayMs));
const roots = [];

function makeUserRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sillybunny-purged-user-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, 'backgrounds'));
    fs.writeFileSync(path.join(root, BACKGROUND), GIF_FIXTURE);
    return root;
}

/**
 * Holds the lock of the metadata index, so that a decode that finishes meanwhile has to queue for its merge.
 * @param {string} root User root
 */
function holdIndexLock(root) {
    const lockPath = path.join(root, 'image-metadata.json.lock');
    return lockFileAsync({
        filePath: path.join(root, 'image-metadata.json'),
        lockPath,
        directory: root,
        queueKey: path.resolve(lockPath),
        stale: 30_000,
        update: 10_000,
    });
}

/**
 * Lets the user be purged after the images are decoded and before the merge of the result gets the lock.
 * @param {string} root User root
 * @param {() => Promise<unknown>} startGeneration Starts the work that decodes and then merges
 * @returns {Promise<{ outcome: PromiseSettledResult<unknown> }>}
 */
async function purgeBetweenDecodeAndMerge(root, startGeneration) {
    const release = await holdIndexLock(root);
    const generation = startGeneration();
    await sleep(DECODE_SETTLE_MS);
    fs.rmSync(root, { recursive: true, force: true });
    await release().catch(() => {});
    const [outcome] = await Promise.allSettled([generation]);
    return { outcome };
}

afterEach(() => {
    jest.restoreAllMocks();
    for (const root of roots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

describe('the metadata index of a purged user', () => {
    test('a decode that ends after the purge does not make the user root again', async () => {
        const root = makeUserRoot();

        const { outcome } = await purgeBetweenDecodeAndMerge(root, () => getOrGenerateMetadataBatch(root, [BACKGROUND], 'bg'));

        // The batch only gets as far as the lock if the decode finished, so a rejection also proves that the test reached its race.
        expect(outcome).toMatchObject({ status: 'rejected', reason: { code: 'ENOENT' } });
        expect(fs.existsSync(root)).toBe(false);
    });

    test('the background queue drops the work of a purged user without a warning', async () => {
        const root = makeUserRoot();
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        const { outcome } = await purgeBetweenDecodeAndMerge(root, () => queueMetadataGeneration(root, [BACKGROUND], 'bg'));

        expect(outcome.status).toBe('fulfilled');
        expect(fs.existsSync(root)).toBe(false);
        expect(warn).not.toHaveBeenCalled();
    });
});
