import { test } from '@playwright/test';
import { variantContextOptions } from '../support/helpers/surface-matrix.js';
import { RING_VIEWPORTS, casesAt, expectOneRingPerStop } from '../support/helpers/focus-ring-carriers.js';
import { SEEDED } from '../support/helpers/focus-ring-cases.js';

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
