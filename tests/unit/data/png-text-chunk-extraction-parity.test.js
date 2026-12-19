/* global globalThis */
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import extractChunksReference from 'png-chunks-extract';
import PNGtext from 'png-chunk-text';

import '../../../src/fetch-patch.js';
import { setConfigFilePath } from '../../../src/util.js';
import {
    createCardPng,
    createCardTextChunk,
    createImageChunks,
    createV1Card,
    createV2Card,
    createV3Card,
    encodePng,
} from '../../support/util/card-corpus.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const originalWorkingDirectory = process.cwd();
const originalDataRoot = globalThis.DATA_ROOT;
const defaultDataRoot = path.join(repoRoot, 'data');

const environment = {
    SILLYTAVERN_PERFORMANCE_USEDISKCACHE: 'true',
    SILLYTAVERN_PERFORMANCE_MEMORYCACHECAPACITY: '100mb',
    SILLYTAVERN_GIT_BACKEND: 'auto',
    SILLYTAVERN_EXTENSIONS_ENABLED: 'true',
};
const originalEnvironment = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
Object.assign(process.env, environment);
process.chdir(repoRoot);
setConfigFilePath(path.join(repoRoot, 'default', 'config.yaml'));
globalThis.DATA_ROOT = defaultDataRoot;
const { default: extract, extractCharacterCardText, extractTextChunks } = await import('../../../src/png/extract.js');

afterAll(() => {
    globalThis.DATA_ROOT = originalDataRoot;
    for (const [key, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
    process.chdir(originalWorkingDirectory);
});

function buildPngChunk(name, data) {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(name, 4, 'latin1');
    Buffer.from(data).copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
}

function buildMultiMbCardPng(card, idatBytes = 2 * 1024 * 1024) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(256, 0);
    ihdr.writeUInt32BE(256, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const textPayload = Buffer.concat([
        Buffer.from('chara\0', 'latin1'),
        Buffer.from(Buffer.from(JSON.stringify(card), 'utf8').toString('base64'), 'latin1'),
    ]);
    const idat = Buffer.alloc(idatBytes, 0x3C);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        buildPngChunk('IHDR', ihdr),
        buildPngChunk('IDAT', idat),
        buildPngChunk('tEXt', textPayload),
        buildPngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function referenceReadCardText(pngBytes) {
    const chunks = extractChunksReference(new Uint8Array(pngBytes));
    const textChunks = chunks.filter(chunk => chunk.name === 'tEXt').map(chunk => PNGtext.decode(chunk.data));
    if (textChunks.length === 0) {
        throw new Error('No PNG metadata.');
    }
    const ccv3 = textChunks.find(chunk => chunk.keyword.toLowerCase() === 'ccv3');
    if (ccv3) {
        return Buffer.from(ccv3.text, 'base64').toString('utf8');
    }
    const chara = textChunks.find(chunk => chunk.keyword.toLowerCase() === 'chara');
    if (chara) {
        return Buffer.from(chara.text, 'base64').toString('utf8');
    }
    throw new Error('No PNG metadata.');
}

describe('PNG fast tEXt extraction parity', () => {
    const { header, pixels, end } = createImageChunks();

    test('matches reference png-chunks-extract + png-chunk-text across V1, V2, V3, case variants, and multi-MB IDAT', () => {
        const v1 = createV1Card();
        const v2 = createV2Card();
        const v3 = createV3Card();
        const cases = [
            createCardPng(v1, ['chara']),
            createCardPng(v2, ['chara']),
            createCardPng(v3, ['chara', 'ccv3']),
            createCardPng(v3, ['CCV3', 'CHARA']),
            encodePng([header, pixels, createCardTextChunk('chara', v2), createCardTextChunk('ccv3', v3), end]),
            buildMultiMbCardPng(v2, 2 * 1024 * 1024),
        ];

        for (const png of cases) {
            const u8 = new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
            const refChunks = extractChunksReference(u8);
            const fastChunks = extract(u8);
            expect(fastChunks.map(c => c.name)).toEqual(refChunks.map(c => c.name));
            for (let i = 0; i < refChunks.length; i++) {
                expect(Buffer.from(fastChunks[i].data).equals(Buffer.from(refChunks[i].data))).toBe(true);
            }

            const refTextChunks = refChunks.filter(c => c.name === 'tEXt');
            const fastTextChunks = extractTextChunks(u8);
            expect(fastTextChunks.length).toBe(refTextChunks.length);
            for (let i = 0; i < refTextChunks.length; i++) {
                expect(Buffer.from(fastTextChunks[i].data).equals(Buffer.from(refTextChunks[i].data))).toBe(true);
            }

            expect(extractCharacterCardText(u8)).toBe(referenceReadCardText(u8));
        }
    });

    test('extractTextChunks and extractCharacterCardText reject a corrupted IDAT, like the full extract', () => {
        const png = buildMultiMbCardPng(createV2Card(), 256 * 1024);
        // Flip a byte inside the IDAT payload (signature=8, IHDR=25, IDAT header=8 -> offset 41).
        const corruptedIdat = Buffer.from(png);
        corruptedIdat[41] ^= 0xFF;

        expect(() => extract(corruptedIdat)).toThrow(/^CRC values for IDAT header do not match/);
        expect(() => extractTextChunks(corruptedIdat)).toThrow(/^CRC values for IDAT header do not match/);
        expect(() => extractCharacterCardText(corruptedIdat)).toThrow(/^CRC values for IDAT header do not match/);
    });

    test('extractCharacterCardText rejects every single-bit flip and every cut that the reference parser rejects, and reads the same text from the rest', () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        // The reference parser allocates the length that a chunk declares, so flips in a length field are left to the
        // bounds tests (a flipped high bit makes it allocate gigabytes).
        const lengthFieldOffsets = png => {
            const offsets = new Set();
            for (let start = 8; start < png.length; start += 12 + png.readUInt32BE(start)) {
                for (let index = 0; index < 4; index++) {
                    offsets.add(start + index);
                }
            }
            return offsets;
        };
        const outcome = (read, bytes) => {
            try {
                return { text: read(new Uint8Array(bytes)) };
            } catch (error) {
                return { error: error.message };
            }
        };
        const bases = [
            createCardPng(createV2Card(), ['chara']),
            createCardPng(createV3Card(), ['chara', 'ccv3']),
            buildMultiMbCardPng(createV2Card(), 64),
        ];

        const disagreements = [];
        let compared = 0;
        const compare = (label, bytes) => {
            compared++;
            const reference = outcome(referenceReadCardText, bytes);
            const bulk = outcome(extractCharacterCardText, bytes);
            if (('error' in reference) !== ('error' in bulk) || reference.text !== bulk.text) {
                disagreements.push({ label, reference, bulk: 'error' in bulk ? { error: bulk.error } : { text: String(bulk.text).slice(0, 20) } });
            }
        };

        for (const [baseIndex, png] of bases.entries()) {
            const skipped = lengthFieldOffsets(png);
            for (let offset = 0; offset < png.length; offset++) {
                for (let bit = 0; bit < 8 && !skipped.has(offset); bit++) {
                    const flipped = Buffer.from(png);
                    flipped[offset] ^= 1 << bit;
                    compare(`base ${baseIndex} flip ${offset}:${bit}`, flipped);
                }
                compare(`base ${baseIndex} cut at ${offset}`, png.subarray(0, offset));
            }
        }

        expect(compared).toBeGreaterThan(5000);
        expect(disagreements).toEqual([]);
    });

    test('extractCharacterCardText rejects a corrupted byte inside a large IDAT, as the reference parser does', () => {
        const png = buildMultiMbCardPng(createV2Card(), 2 * 1024 * 1024);
        for (const offset of [41, 1_000_000, 2 * 1024 * 1024 + 20]) {
            const corrupted = Buffer.from(png);
            corrupted[offset] ^= 0x01;
            expect(() => referenceReadCardText(corrupted)).toThrow(/^CRC values for/);
            expect(() => extractCharacterCardText(corrupted)).toThrow(/^CRC values for/);
        }
    });

    test('extractTextChunks and extractCharacterCardText still reject corrupted tEXt CRC, NUL bytes, bad header, and bounds overrun', () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const png = createCardPng(createV2Card(), ['chara']);

        // Flip a byte in the tEXt chunk CRC (just before the 12-byte IEND chunk).
        const badTextCrc = Buffer.from(png);
        badTextCrc[badTextCrc.length - 13] ^= 0xFF;
        expect(() => extractTextChunks(badTextCrc)).toThrow(/^CRC values for tEXt header do not match/);
        expect(() => extractCharacterCardText(badTextCrc)).toThrow(/^CRC values for tEXt header do not match/);

        // Bad header.
        expect(() => extractTextChunks(Buffer.from('not a png'))).toThrow(/^Invalid \.png file header/);

        // Bounds overrun.
        const overrun = Buffer.from(png);
        overrun.writeUInt32BE(1024 * 1024, 8);
        expect(() => extractTextChunks(overrun)).toThrow(/^PNG chunk at byte 8 runs past the end of the file$/);

        // NUL inside tEXt value.
        const nulTextPng = encodePng([
            header,
            pixels,
            { name: 'tEXt', data: new Uint8Array(Buffer.from('chara\0abc\0def', 'latin1')) },
            end,
        ]);
        expect(() => extractCharacterCardText(nulTextPng)).toThrow(/^Invalid NULL character/);

        // No text chunks.
        expect(() => extractCharacterCardText(encodePng([header, pixels, end]))).toThrow(/^No PNG metadata\.$/);
    });
});
