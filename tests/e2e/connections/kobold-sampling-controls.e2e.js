import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

const SLIDERS = [
    { id: 'smoothing_factor', label: 'Smoothing Factor', value: '1.25' },
    { id: 'dynatemp_range', label: 'Dynamic Temp. Range', value: '0.75' },
    { id: 'dynatemp_exponent', label: 'Dynamic Temp. Exponent', value: '2.5' },
];

/** Reads `kai_settings` from the module instance that the app loaded. */
const readKoboldSetting = (page, name) => page.evaluate(async key => (await import('/scripts/kai-settings.js')).kai_settings[key], name);

for (const backend of ['kobold', 'koboldhorde']) {
    test(`The ${backend} Sampling page holds the smoothing, dynamic temperature and Singleline controls and writes kai_settings`, async ({ page }) => {
        await bootApp(page, { writes: 'stubbed', backend });
        await openPage(page, 'left:sampling');
        const section = page.locator('#sb-sampling-kobold');
        await expect(section).toBeVisible();

        const algorithms = section.locator('[data-sb-sampling-group="algorithms"]');
        for (const { id, label, value } of SLIDERS) {
            const card = algorithms.locator(`[data-sb-sampling-control="#${id}"]`);
            await expect(card).toBeVisible();
            await expect(card.locator('.ds-row-slider .ds-row-label')).toHaveText(label);
            await card.locator(`#${id}`).fill(value);
            await expect.poll(() => readKoboldSetting(page, id)).toBe(Number(value));
            await expect(card.locator(`#${id}_counter`)).toHaveValue(value);
        }

        const singleline = section.locator('[data-sb-sampling-group="output"] [data-sb-sampling-control="#singleline"]');
        await expect(singleline).toBeVisible();
        await expect(singleline.locator('.ds-row-switch .ds-row-label')).toHaveText('Singleline');
        const checkbox = singleline.locator('#singleline');
        const before = await readKoboldSetting(page, 'singleline');
        await checkbox.click();
        await expect.poll(() => readKoboldSetting(page, 'singleline')).toBe(!before);
        await expect(checkbox).toBeChecked({ checked: !before });

        const presets = page.locator('[data-sb-panel="prompting"]');
        await openPage(page, 'left:prompting');
        await expect(presets.locator('#smoothing_factor, #dynatemp_range, #dynatemp_exponent, #singleline')).toHaveCount(0);
        await expect(presets.getByText(/Smoothing Factor|Dynamic Temp\.|Singleline/)).toHaveCount(0);
    });
}

test('The Text Completions Sampling page keeps its smoothing and dynamic temperature expanders and gains no Kobold rows', async ({ page }) => {
    await bootApp(page, { writes: 'stubbed', backend: 'textgenerationwebui' });
    await openPage(page, 'left:sampling');
    const section = page.locator('#sb-sampling-textgenerationwebui');
    await expect(section.locator('[data-sb-sampling-control="#smoothingBlock"].ds-row-expander')).toHaveCount(1);
    await expect(section.locator('[data-sb-sampling-control="#dynatemp_block_ooba"].ds-row-expander')).toHaveCount(1);
    await expect(section.locator('[data-sb-sampler-id="smoothing_factor"], [data-sb-sampler-id="dynatemp_range"], [data-sb-sampler-id="dynatemp_exponent"], [data-sb-sampler-id="singleline"]')).toHaveCount(0);
});
