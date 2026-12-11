import { expect, test } from '@playwright/test';
import { variantContextOptions } from '../helpers/surface-matrix.js';
import { RING_VIEWPORTS, casesAt, expectOneRingPerStop } from '../helpers/focus-ring-carriers.js';
import { bootSurfaceApp, openSurface } from '../helpers/surfaces/boot.js';
import { surfaceById } from '../helpers/surfaces/index.js';
import { SEEDED } from '../helpers/focus-ring-cases.js';

/**
 * The seeded half of `focus-ring-one-per-stop.e2e.js`: the surfaces whose controls need the audit's fixtures (an agent, a
 * persona, a lorebook entry, a chat), so it runs with `playwright.audit.config.js`, which seeds them.
 */

for (const viewport of RING_VIEWPORTS) {
    test.describe(`one focus ring per stop at ${viewport}`, () => {
        test.use(variantContextOptions({ viewport }));

        for (const ringCase of casesAt(SEEDED, viewport)) {
            // eslint-disable-next-line playwright/expect-expect -- The assertions are in `expectOneRingPerStop`.
            test(`${ringCase.surface}${ringCase.state ? ` ${ringCase.state}` : ''}`, async ({ page, baseURL }) => {
                await expectOneRingPerStop({ page, baseURL }, ringCase, viewport);
            });
        }
    });
}

// K-11: the Role select of the character editor is a hidden transport (opacity 0, one pixel) beside a segmented control. A
// Tab stop on it shows no ring, because nothing visible takes the focus, so Tab skips it and the segmented control is the stop.
for (const viewport of RING_VIEWPORTS) {
    test.describe(`hidden transport controls at ${viewport}`, () => {
        test.use(variantContextOptions({ viewport }));

        test('the Role select of the character editor is not a Tab stop', async ({ page, baseURL }) => {
            const surface = surfaceById('editor.character');
            await bootSurfaceApp(page, baseURL, { variant: { viewport }, needs: surface.needs });
            await openSurface(page, surface, { viewport });
            const select = page.locator('select#depth_prompt_role');
            await expect(select).toHaveCSS('opacity', '0');
            expect(await select.evaluate(element => element.tabIndex)).toBe(-1);
            await expect(page.locator('.sb-boolean-radio-group[aria-label="Role"] input[type="radio"]').first()).toBeAttached();
        });
    });
}
