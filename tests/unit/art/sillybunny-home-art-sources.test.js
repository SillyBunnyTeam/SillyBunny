/* eslint-disable playwright/no-standalone-expect -- Jest contracts for the shipped art files. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';
import { getPixelArt, getPixelMotionFile, listPixelArtIds } from '../../../public/scripts/sillybunny-home/art-sources.js';
import { readArtManifest } from '../../support/helpers/art-manifest.js';
import { readImageSize } from '../../support/helpers/image-size.js';

const IMAGES = fileURLToPath(new URL('../../../public/img/sillybunny/', import.meta.url));
const PLACEMENT_TYPES = ['still', 'scene'];

function fileOf(id) {
    return decodeURIComponent(new URL(getPixelArt(id).url, 'http://localhost').pathname.replace('/img/sillybunny/', ''));
}

describe('the pixel art table', () => {
    const { assets } = readArtManifest();

    test.each(listPixelArtIds())('%s names a file whose size is the size in the table', (id) => {
        const art = getPixelArt(id);
        const size = readImageSize(readFileSync(`${IMAGES}${fileOf(id)}`));

        expect(size).toEqual({ width: art.width, height: art.height });
    });

    test.each(listPixelArtIds())('%s is a Home placement of the art manifest, on the grid of the table, with the motion of the table', (id) => {
        const art = getPixelArt(id);
        const motion = getPixelMotionFile(id);

        expect(PLACEMENT_TYPES).toContain(assets[id].type);
        expect(assets[id]).toMatchObject({ key: 'home', grid: [art.width, art.height] });
        expect(assets[id].outputs[0].path).toBe(`public/img/sillybunny/${fileOf(id)}`);
        expect(assets[id].motion?.output ?? null).toBe(motion === null ? null : `public/img/sillybunny/${motion}`);
    });

    test('lists every Home placement of the art manifest', () => {
        const placements = Object.keys(assets).filter(id => assets[id].key === 'home' && PLACEMENT_TYPES.includes(assets[id].type));

        expect(listPixelArtIds().sort()).toEqual(placements.sort());
    });

    test('the URL carries the version of the picture set, so the service worker fetches a changed file', () => {
        for (const id of listPixelArtIds()) {
            expect(getPixelArt(id).url).toMatch(/\?v=\d{8}[a-z]$/);
        }
    });

    test('a picture that can be the shorter figure of a banner has a chin row inside its own rows, and no other picture has one', () => {
        const withChin = listPixelArtIds().filter(id => getPixelArt(id).chin !== undefined);

        expect(withChin).toEqual(['about-tewi']);
        const { chin, height } = getPixelArt('about-tewi');
        // Her skin ends at row 70 and the outline of her chin takes rows 71 to 73, so the line under it is row 74.
        expect(chin).toBe(74);
        expect(Number.isInteger(chin) && chin > 0 && chin < height).toBe(true);
        // The chin is in the top quarter of the figure.
        expect(chin / height).toBeLessThan(0.25);
    });

    test('asking for art that is not in the table fails with its name', () => {
        expect(() => getPixelArt('not-art')).toThrow('not-art');
    });
});
