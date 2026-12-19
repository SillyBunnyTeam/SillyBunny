import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import { setConfigFilePath } from '../../../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));

const { generateThumbnail } = await import('../../../src/endpoints/thumbnails.js');

describe('the log line of a thumbnail that cannot be made', () => {
    let tempRoot;
    let directories;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-thumb-log-'));
        directories = {
            characters: path.join(tempRoot, 'characters'),
            thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
            thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
        };
        for (const folder of Object.values(directories)) {
            fs.mkdirSync(folder, { recursive: true });
        }
    });

    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    test('names a file with a percent sequence in its name as it is', async () => {
        const fileName = 'a%sb%d.png';
        fs.writeFileSync(path.join(directories.characters, fileName), Buffer.from('this is not a png'));
        const errors = jest.spyOn(console, 'error').mockImplementation(() => {});

        const result = await generateThumbnail(directories, 'avatar', fileName, false, false, 'desktop');

        expect(result.path).toBeNull();
        expect(errors).toHaveBeenCalled();
        // console.error() formats its arguments like util.format(), so this is the text that reaches the log.
        const logged = errors.mock.calls.map(args => format(...args)).join('\n');
        expect(logged).toContain(fileName);
    });
});
