import { test } from '@playwright/test';
import { VIEWPORTS, openRoleplayTranscript } from '../../support/helpers/transcript.js';
import { expectOneRing } from '../../support/helpers/focus-ring-carriers.js';
import { bootApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';

/**
 * One focus ring per stop on Home and in the Summarize panel, on the bundled content (DESIGN.md, Elevation, Focus Ring): a Home card
 * is one button laid over its card, and the card draws the ring; a checkbox that is not a switch draws the outline ring alone.
 */

inEngines(() => {
    for (const [name, context] of [['1440x900', VIEWPORTS.desktop], ['390x844', VIEWPORTS.phone]]) {
        test.describe(`focus rings at ${name}`, () => {
            test.use({ ...context, contextOptions: { reducedMotion: 'reduce' } });

            // eslint-disable-next-line playwright/expect-expect -- The assertions are in `expectOneRing`.
            test('a Home card draws the ring on the card, and the button over it none', async ({ page }) => {
                await bootApp(page, { writes: 'stubbed' });
                await expectOneRing(page, { selector: 'button.sbHomeCardOpen', drawer: '.sbHomeCard', name: 'card' }, `Home card @${name}`);
            });

            // eslint-disable-next-line playwright/expect-expect -- The assertions are in `expectOneRing`.
            test('a checkbox of the Summarize panel draws the outline ring alone', async ({ page, baseURL }) => {
                await openRoleplayTranscript(page, baseURL);
                await page.evaluate(() => document.getElementById('summaryExtensionPopoutButton').click());
                await page.locator('#summaryExtensionPopout').waitFor({ state: 'visible' });
                await expectOneRing(page, { selector: '#memory_frozen', name: 'checkbox' }, `Summarize checkbox @${name}`);
            });
        });
    }
});
