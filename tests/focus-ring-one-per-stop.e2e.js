import { test } from '@playwright/test';
import { variantContextOptions } from './helpers/surface-matrix.js';
import { RING_VIEWPORTS, casesAt, expectOneRingPerStop } from './helpers/focus-ring-carriers.js';
import { FREE } from './helpers/focus-ring-cases.js';
import { EXCLUDED_FROM, inEngines } from './support/engines.js';

/**
 * One focus ring per Tab stop, on the element that DESIGN.md names (Elevation, Focus Ring): a control that shows no ring, or a
 * ring on the control and on its row, field or card at once, is a gap of the keyboard audit (`ring/no-ring`, `ring/two-rings`).
 * The cases here need no seeded data, so every engine runs them; the seeded surfaces are in `audit/focus-ring-one-per-stop.e2e.js`.
 * Focus is always a keyboard focus: `:focus-visible` after a click differs between the engines.
 */

inEngines(() => {
    for (const viewport of RING_VIEWPORTS) {
        test.describe(`one focus ring per stop at ${viewport}`, () => {
            test.use(variantContextOptions({ viewport }));

            for (const ringCase of casesAt(FREE, viewport)) {
                // eslint-disable-next-line playwright/expect-expect -- The assertions are in `expectOneRingPerStop`.
                test(`${ringCase.surface}${ringCase.state ? ` ${ringCase.state}` : ''}`, ringCase.noFirefox ? { tag: EXCLUDED_FROM.firefox } : {}, async ({ page, baseURL }) => {
                    await expectOneRingPerStop({ page, baseURL }, ringCase, viewport);
                });
            }
        });
    }
});
