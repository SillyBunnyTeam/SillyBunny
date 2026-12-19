import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../../../src/util.js';
import { removeTempDir } from '../../support/util/remove-temp-dir.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));
const { getOrGenerateMetadataBatch, queueMetadataGeneration, METADATA_FILE } = await import('../../../src/endpoints/image-metadata.js');

const platform = Object.getOwnPropertyDescriptor(process, 'platform');
const gif = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
const hash = 'b1442e85b03bdcaf66dc58c7abb98745dd2687d86350be9a298a1d9382ac849b';
const paths = ['backgrounds/a.gif', 'backgrounds/b.gif'];
const index = {
    version: 1,
    folders: [{ id: 'f', name: 'F', thumbnailFile: '' }],
    images: { [paths[0]]: { folderIds: ['f'] }, [paths[1]]: { folderIds: [] } },
};
let root;
let indexPath;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'metadata-retry-'));
    indexPath = path.join(root, METADATA_FILE);
    fs.mkdirSync(path.join(root, 'backgrounds'));
    for (const file of paths) {
        fs.writeFileSync(path.join(root, file), gif);
    }
    fs.writeFileSync(indexPath, JSON.stringify(index));
    Object.defineProperty(process, 'platform', { value: 'win32' });
});

afterEach(() => {
    Object.defineProperty(process, 'platform', platform);
    jest.restoreAllMocks();
    removeTempDir(root);
});

test.each(['EPERM', 'EBUSY', 'EACCES'])('queued generation keeps hashes and folders after one refused rename (%s)', async code => {
    const rename = jest.spyOn(fs, 'rename').mockImplementationOnce((from, to, callback) => {
        callback(Object.assign(new Error(code), { code, syscall: 'rename' }));
    });

    await queueMetadataGeneration(root, paths, 'bg');

    expect(rename).toHaveBeenCalledWith(expect.any(String), expect.stringContaining(METADATA_FILE), expect.any(Function));
    expect(JSON.parse(fs.readFileSync(indexPath, 'utf8'))).toMatchObject({
        folders: index.folders,
        images: { [paths[0]]: { hash, folderIds: ['f'] }, [paths[1]]: { hash, folderIds: [] } },
    });
});

test('a permanently refused rename rejects the batch after three retries and leaves the index intact', async () => {
    const error = Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'rename' });
    const rename = jest.spyOn(fs, 'rename').mockImplementation((from, to, callback) => callback(error));

    await expect(getOrGenerateMetadataBatch(root, paths, 'bg')).rejects.toBe(error);
    expect(rename).toHaveBeenCalledTimes(4);
    expect(JSON.parse(fs.readFileSync(indexPath, 'utf8'))).toEqual(index);
});
