import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';
import { BUNDLED_THEME_NAMES, selectTheme } from '../../support/helpers/page-contrast.js';

/*
 * The sheet for phones (sillybunny-paper-theme.css) rounds controls to the Control radius. An input inside a row has the
 * radius that its own style gives it (DESIGN.md: "The row is the field: it has no inner fill, border or radius"), so the sheet
 * must leave it as it is.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const PAGES = ['right:data-security', 'right:messages', 'right:appearance', 'right:backgrounds', 'right:bars', 'right:replies', 'right:characters-prompts', 'right:thumbnails', 'right:server', 'left:connections', 'left:sampling'];

/** The corner radius of every input of the open settings page that a person sees, in document order. */
const radiiOfOpenPage = page => page.evaluate(() => [...document.querySelectorAll('[data-sb-panel] :is(input, textarea)')]
    .filter(field => !['checkbox', 'radio', 'hidden'].includes(field.type))
    .filter(field => field.closest('[data-sb-panel]').getAttribute('aria-hidden') === 'false' && field.getBoundingClientRect().width > 0)
    .map((field, index) => [`${index}: ${field.tagName.toLowerCase()}#${field.id}.${[...field.classList].join('.')}`, getComputedStyle(field).borderTopLeftRadius]));

async function radiiAt(page, viewport) {
    await page.setViewportSize(viewport);
    await bootApp(page, { writes: 'stubbed' });
    const radii = {};
    for (const id of PAGES) {
        await openPage(page, id);
        if (id === 'right:backgrounds') {
            // The Background gallery mounts when the browser is idle after the page opens, and it adopts the search field of
            // the page and gives it a class. A read before that sees the raw field, and a read after it sees the adopted one.
            await expect(page.locator('#bg-filter')).toHaveClass(/\bsb-search-entry__input\b/);
        }
        radii[id] = await radiiOfOpenPage(page);
    }
    return radii;
}

inEngines(() => {
    test.describe('the sheet for phones', () => {
        test.describe.configure({ timeout: 120_000 });

        test('leaves every input of a settings page with the radius that it has on a wide screen', async ({ page }) => {
            const wide = await radiiAt(page, DESKTOP);
            const narrow = await radiiAt(page, PHONE);

            expect(Object.keys(narrow)).toEqual(PAGES);
            for (const id of PAGES) {
                expect(wide[id].length).toBeGreaterThan(0);
                expect({ id, radii: narrow[id] }).toEqual({ id, radii: wide[id] });
            }
        });

        test('keeps the Control radius on an input that is not in a row', async ({ page }) => {
            await page.setViewportSize(PHONE);
            await bootApp(page, { writes: 'stubbed' });
            await openPage(page, 'right:data-security');

            const radius = await page.locator('#sb-settings-search-input').evaluate(field => getComputedStyle(field).borderTopLeftRadius);
            expect(radius).toBe('9px');
        });

        test('keeps the corners of the inputs of a row in every bundled theme', async ({ page }) => {
            await page.setViewportSize(PHONE);
            await bootApp(page, { writes: 'stubbed' });
            // The row inputs of these pages stay in the document when another page opens, so one read per theme covers them.
            await openPage(page, 'right:data-security');
            await openPage(page, 'right:messages');
            await openPage(page, 'right:replies');
            const rowInputs = {
                entry: '#sb-import-path-input',
                'spin row': '#auto_swipe_minimum_length',
                'number beside a slider': '#chat_truncation_counter',
                'slider track': '#chat_truncation',
            };
            const expected = { entry: '0px', 'spin row': '0px', 'number beside a slider': '0px', 'slider track': '999px' };

            const found = [];
            for (const theme of BUNDLED_THEME_NAMES) {
                await selectTheme(page, theme);
                found.push([theme, await page.evaluate(selectors => Object.fromEntries(Object.entries(selectors)
                    .map(([name, selector]) => [name, getComputedStyle(document.querySelector(selector)).borderTopLeftRadius])), rowInputs)]);
            }
            const wrong = found.filter(([, radii]) => JSON.stringify(radii) !== JSON.stringify(expected)).map(([theme, radii]) => `${theme}: ${JSON.stringify(radii)}`);

            expect(BUNDLED_THEME_NAMES.length).toBeGreaterThan(50);
            expect(wrong).toEqual([]);
        });
    });
});
