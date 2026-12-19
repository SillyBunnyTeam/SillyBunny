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

inEngines(() => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        test.describe(`first Regex selection at ${viewport.width}px`, () => {
            test.beforeEach(async ({ page }) => {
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
            });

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
