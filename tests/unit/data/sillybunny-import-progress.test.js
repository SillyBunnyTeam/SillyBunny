import { describe, expect, test } from '@jest/globals';

import { startImportProgressLog } from '../../../src/sillybunny-import-progress.js';

const START_TIME = 1_000_000;

function startLog(source = 'folder') {
    let time = START_TIME;
    const lines = [];
    const { addFile, finish } = startImportProgressLog({ handle: 'ada', source, now: () => time, log: line => lines.push(line) });
    return {
        lines,
        addFile,
        finish,
        moveTo: (millisecondsSinceStart) => {
            time = START_TIME + millisecondsSinceStart;
        },
    };
}

describe('the start line', () => {
    test('names a folder import, and comes before any file', () => {
        expect(startLog('folder').lines).toEqual(['Importing a SillyTavern folder for "ada". Keep SillyBunny running until the import finishes.']);
    });

    test('names a backup ZIP import', () => {
        expect(startLog('zip').lines).toEqual(['Importing a SillyTavern backup ZIP for "ada". Keep SillyBunny running until the import finishes.']);
    });
});

describe('progress lines', () => {
    test('come once 5 s have passed since the start line, and not before', () => {
        const log = startLog();

        log.moveTo(4999);
        log.addFile();
        expect(log.lines).toHaveLength(1);

        log.moveTo(5000);
        log.addFile();
        expect(log.lines.slice(1)).toEqual(['SillyTavern import for "ada": 2 files imported so far.']);
    });

    test('measure the next 5 s from the last progress line', () => {
        const log = startLog();

        log.moveTo(6000);
        log.addFile();
        log.moveTo(10_999);
        log.addFile();
        log.moveTo(11_000);
        log.addFile();

        expect(log.lines.slice(1)).toEqual([
            'SillyTavern import for "ada": 1 file imported so far.',
            'SillyTavern import for "ada": 3 files imported so far.',
        ]);
    });
});

describe('the end line', () => {
    test.each([
        [0, '0 files'],
        [1, '1 file'],
        [2, '2 files'],
    ])('counts %i imported files as "%s"', (count, files) => {
        const log = startLog();
        for (let index = 0; index < count; index++) {
            log.addFile();
        }

        log.finish();

        expect(log.lines.at(-1)).toBe(`SillyTavern import for "ada" finished: ${files} in under 1 s.`);
    });

    // The minutes come from the rounded seconds, so that 59.5 s and 119.6 s give a full minute and no line says "60 s".
    test.each([
        [999, 'under 1 s'],
        [1000, '1 s'],
        [1499, '1 s'],
        [1500, '2 s'],
        [59_499, '59 s'],
        [59_500, '1 min 0 s'],
        [60_000, '1 min 0 s'],
        [119_600, '2 min 0 s'],
        [754_400, '12 min 34 s'],
    ])('gives a duration of %i ms as "%s"', (milliseconds, duration) => {
        const log = startLog();
        log.addFile();
        log.addFile();

        log.moveTo(milliseconds);
        log.finish();

        expect(log.lines).toEqual([
            'Importing a SillyTavern folder for "ada". Keep SillyBunny running until the import finishes.',
            `SillyTavern import for "ada" finished: 2 files in ${duration}.`,
        ]);
    });
});
