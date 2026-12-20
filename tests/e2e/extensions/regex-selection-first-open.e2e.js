import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

const names = ['Atlas', 'Bestiary', 'Codex', 'Dossier', 'Ephemera'];
const scripts = names.map(name => ({
    id: `cold-${name.toLowerCase()}`, scriptName: name, findRegex: `/${name}/g`, replaceString: '', trimStrings: [], placement: [2],
    disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: false, substituteRegex: 0, minDepth: null, maxDepth: null,
}));

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(90_000);

/** Opens the Regex page with five scripts. Nothing loads the mode but the page itself. */
async function openRegex(page, viewport) {
    await page.setViewportSize(viewport);
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok', version: route.request().postDataJSON()._version + 1 } }));
    await bootApp(page, {
        writes: 'stubbed',
        settings: settings => {
            settings.power_user.reduced_motion = false;
            settings.extension_settings.regex = scripts;
        },
    });
    await openPage(page, 'right:extensions');
    const section = page.locator('#regex_container');
    if (!await section.isVisible()) await page.locator('[data-sb-subpage-row="regex_container"]').click();
    await expect(page.locator('#saved_regex_scripts .regex-script-label')).toHaveCount(names.length);
}

inEngines(() => {
    test('a Ctrl+click that comes before the mode has loaded selects the script and opens no editor', async ({ page }) => {
        let release;
        const held = new Promise((resolve) => { release = resolve; });
        await page.route('**/scripts/extensions/regex/sillybunny-selection.js*', async (route) => {
            await held;
            await route.fallback();
        });
        await openRegex(page, { width: 1440, height: 900 });
        await page.locator('#saved_regex_scripts .regex_script_name', { hasText: 'Codex' }).click({ modifiers: ['ControlOrMeta'] });
        release();
        await expect(page.locator('#regex_container .regex_settings')).toHaveAttribute('data-selection-mode', 'true');
        await expect(page.locator('#saved_regex_scripts .regex-script-label:has(.sb-selection-check:checked) .regex_script_name')).toHaveText(['Codex']);
        await expect(page.locator('.regex_editor')).toHaveCount(0);
    });

    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        test.describe(`first Regex selection at ${viewport.width}px`, () => {
            test.beforeEach(({ page }) => openRegex(page, viewport));

            test('the first Shift+click finds the list Tab stop and takes a range', async ({ page }) => {
                const rows = page.locator('#saved_regex_scripts .regex-script-label');
                await rows.nth(3).locator('.regex_script_name').click({ modifiers: ['Shift'] });
                const checked = () => rows.evaluateAll(nodes => nodes.flatMap((row, index) => row.querySelector('.sb-selection-check:checked') ? [index] : []));
                await expect(page.locator('#regex_container .regex_settings')).toHaveAttribute('data-selection-mode', 'true');
                expect(await checked()).toEqual([0, 1, 2, 3]);
            });
        });
    }
});
