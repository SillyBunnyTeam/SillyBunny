import { expect, test } from '@playwright/test';
import { VIEWPORTS, openRoleplayTranscript } from '../../support/helpers/transcript.js';
import { expectOneRing, readRingOf } from '../../support/helpers/focus-ring-carriers.js';
import { inEngines } from '../../support/engines.js';

/**
 * One focus ring per stop in the composer of a roleplay chat (DESIGN.md, Elevation, Focus Ring): the text box rings while it has
 * the focus itself, a button beside it rings on its own, and neither lights the other. Runs in the main suite on the bundled
 * character, so it needs no seeded data. The focus is always a keyboard focus.
 */

const BOX = '#send_textarea';
const BUTTONS = [
    { selector: '#options_button', name: 'chat actions button' },
    { selector: '#extensionsMenuButton', name: 'extensions button' },
];

/** What the text box shows for its focus: the border colour and the box-shadow. */
const treatmentOfBox = page => page.locator(BOX).evaluate(box => {
    const style = getComputedStyle(box);
    return { border: style.borderTopColor, shadow: style.boxShadow };
});

inEngines(() => {
    for (const [name, context] of [['1440x900', VIEWPORTS.desktop], ['390x844', VIEWPORTS.phone]]) {
        test.describe(`composer focus rings at ${name}`, () => {
            test.use({ ...context, contextOptions: { reducedMotion: 'reduce' } });

            test.beforeEach(async ({ page, baseURL }) => {
                await openRoleplayTranscript(page, baseURL);
                await page.addStyleTag({ content: '#toast-container, .toast { display: none !important; }' });
            });

            // eslint-disable-next-line playwright/expect-expect -- The assertions are in `expectOneRing`.
            test('the text box draws one ring, on itself', async ({ page }) => {
                await expectOneRing(page, { selector: BOX, name: 'send box' }, `send box @${name}`);
            });

            for (const button of BUTTONS) {
                // eslint-disable-next-line playwright/expect-expect -- The assertions are in `expectOneRing`.
                test(`${button.name} draws one ring, on itself`, async ({ page }) => {
                    await expectOneRing(page, button, `${button.name} @${name}`);
                });
            }

            test('a composer button that has the focus leaves the text box without a focus treatment', async ({ page }) => {
                await page.evaluate(() => document.activeElement?.blur());
                const atRest = await treatmentOfBox(page);
                const ring = await readRingOf(page, page.locator(BUTTONS[0].selector));
                expect(ring.visible).toBe(true);
                expect(await treatmentOfBox(page)).toEqual(atRest);
                // The box that has the focus itself is lit: the check above compares with something that can change.
                await readRingOf(page, page.locator(BOX));
                expect(await treatmentOfBox(page)).not.toEqual(atRest);
            });
        });
    }

    test.describe('a tap on Send at 390x844', () => {
        test.use({ ...VIEWPORTS.phone, contextOptions: { reducedMotion: 'reduce' } });

        test('keeps the focus, and so the ring, in the text box', async ({ page, baseURL }) => {
            await openRoleplayTranscript(page, baseURL);
            await page.addStyleTag({ content: '#toast-container, .toast { display: none !important; }' });
            await page.locator(BOX).focus();
            const lit = await treatmentOfBox(page);
            // The test server has no API connection, so Send is aria-disabled; the tap still reaches it (as in mobile-intent-focus.e2e.js).
            // eslint-disable-next-line playwright/no-force-option -- Send is aria-disabled here, which Playwright waits for.
            await page.locator('#send_but').tap({ force: true });
            await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('send_textarea');
            expect(await treatmentOfBox(page)).toEqual(lit);
        });
    });
});
