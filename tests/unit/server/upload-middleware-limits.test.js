import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { setConfigFilePath } from '../../../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));

const MEGABYTE = 1024 * 1024;
/** @type {any[]} */
const multerOptions = [];

jest.unstable_mockModule('multer', () => ({
    default: (/** @type {any} */ options) => {
        multerOptions.push(options);
        return { single: () => (/** @type {any} */ _req, /** @type {any} */ _res, /** @type {Function} */ next) => next() };
    },
}));

const { getUploadMiddleware } = await import('../../../src/middleware/multerMonkeyPatch.js');

/** @param {string | undefined} value Value of `uploads.maxFileSizeMb`, or undefined for the default */
function limitsFor(value) {
    if (value === undefined) delete process.env.SILLYTAVERN_UPLOADS_MAXFILESIZEMB;
    else process.env.SILLYTAVERN_UPLOADS_MAXFILESIZEMB = value;
    multerOptions.length = 0;
    getUploadMiddleware('/uploads');
    return multerOptions[0].limits;
}

describe('upload size limits', () => {
    afterEach(() => {
        delete process.env.SILLYTAVERN_UPLOADS_MAXFILESIZEMB;
    });

    test('the default limits a file and a text field to 500 MB', () => {
        expect(limitsFor(undefined)).toEqual({ fileSize: 500 * MEGABYTE, fieldSize: 500 * MEGABYTE });
    });

    test('a lower file limit also limits a text field', () => {
        expect(limitsFor('50')).toEqual({ fileSize: 50 * MEGABYTE, fieldSize: 50 * MEGABYTE });
    });

    test('no file limit keeps the 500 MB text field limit, because multer holds fields in memory', () => {
        expect(limitsFor('0')).toEqual({ fileSize: Infinity, fieldSize: 500 * MEGABYTE });
    });

    test('a file limit above 500 MB keeps the text field at 500 MB', () => {
        expect(limitsFor('2000')).toEqual({ fileSize: 2000 * MEGABYTE, fieldSize: 500 * MEGABYTE });
    });
});
