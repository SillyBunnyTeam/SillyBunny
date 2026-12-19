import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { getHeroCentre } from '../../../public/scripts/sillybunny-home/art-sources.js';
import { readRaster } from '../lib/raster.js';
import { REPO_ROOT } from '../test-support/pictures.js';

const PICTURES = join(REPO_ROOT, 'public/img/sillybunny');
/** Art pixels. The table is written with one decimal, so the measure and the table agree well inside one pixel of the art. */
const TOLERANCE = 1;

/** The centre of the opacity of a still, in art pixels from its left edge, as `HERO_CENTRE` in `art-sources.js` records it. */
async function opacityCentre(file) {
    const { width, height, data } = await readRaster(join(PICTURES, file));
    let weight = 0;
    let moment = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const opacity = data[(y * width + x) * 4 + 3] / 255;
            weight += opacity;
            moment += opacity * (x + 0.5);
        }
    }
    return moment / weight;
}

const heroStills = readdirSync(PICTURES).filter((file) => /^hero-[a-z]+(?:-[a-z]+)*@native\.webp$/.test(file));

test('the hero pictures are found', () => {
    assert.deepEqual(heroStills.sort(), ['hero-duo-night@native.webp', 'hero-duo@native.webp']);
});

for (const file of heroStills) {
    const id = file.replace('@native.webp', '');
    test(`${id} is centred where its picture has its weight, so a panel does not lean`, async () => {
        const measured = await opacityCentre(file);

        assert.ok(
            Math.abs(getHeroCentre(id) - measured) <= TOLERANCE,
            `HERO_CENTRE of ${id} in public/scripts/sillybunny-home/art-sources.js is ${getHeroCentre(id)}, and the picture's opacity centres at ${measured.toFixed(1)}. Write ${measured.toFixed(1)} there.`,
        );
    });
}
