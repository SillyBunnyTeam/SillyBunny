import fs from 'node:fs';
import { describe, expect, test } from '@jest/globals';

const read = name => fs.readFileSync(new URL(`../../support/helpers/${name}`, import.meta.url), 'utf8');

/** `alphaOf` and `ringShadows` as written in a file, without comments and without the layout of the lines. */
function ringReaderOf(source) {
    const start = source.indexOf('const alphaOf = colour => {');
    const end = source.search(/\n\s*(?:const sigOf = |const nodes = )/);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim();
}

describe('the focus ring reader', () => {
    test('the one-ring-per-stop check reads a ring as the keyboard audit does', () => {
        // Playwright serialises each reader into the page, so neither file can import the other's.
        expect(ringReaderOf(read('focus-ring-carriers.js'))).toBe(ringReaderOf(read('keyboard-probe.js')));
    });
});
