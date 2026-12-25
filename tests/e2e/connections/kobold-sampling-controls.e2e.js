import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

const SLIDERS = [
    { id: 'smoothing_factor', label: 'Smoothing Factor', value: '1.25', help: 'Smoothing Factor is quadratic sampling value.', key: 'Smoothing_Factor_desc' },
    { id: 'dynatemp_range', label: 'Dynamic Temp. Range', value: '0.75', help: 'Dynamic temperature range value.', key: 'Dynatemp_Range_desc' },
    { id: 'dynatemp_exponent', label: 'Dynamic Temp. Exponent', value: '2.5', help: 'Dynamic temperature exponent value.', key: 'Dynatemp_Exponent_desc' },
];
const SINGLELINE_HELP = 'Output formatting option. When enabled, removes everything after the first line of the output, including the newline.';

/** Reads `kai_settings` from the module instance that the app loaded. */
const readKoboldSetting = (page, name) => page.evaluate(async key => (await import('/scripts/kai-settings.js')).kai_settings[key], name);

for (const backend of ['kobold', 'koboldhorde']) {
    test(`The ${backend} Sampling page holds the smoothing, dynamic temperature and Singleline controls and writes kai_settings`, async ({ page }) => {
        await bootApp(page, { writes: 'stubbed', backend });
        await openPage(page, 'left:sampling');
        const section = page.locator('#sb-sampling-kobold');
        await expect(section).toBeVisible();

        const algorithms = section.locator('[data-sb-sampling-group="algorithms"]');
        for (const { id, label, value, help, key } of SLIDERS) {
            const card = algorithms.locator(`[data-sb-sampling-control="#${id}"]`);
            await expect(card).toBeVisible();
            await expect(card.locator('.ds-row-slider .ds-row-label')).toHaveText(label);
            // The explanation is in the sampler's expander, which the name in its header opens.
            await card.locator(':scope > .ds-row-expander__header > .ds-row-expander__toggle').click();
            const explanation = card.locator(':scope > .ds-row-expander-content .sb-sampling-help');
            await expect(explanation).toBeVisible();
            await expect(explanation).toHaveText(help);
            await expect(explanation).toHaveAttribute('data-i18n', key);
            await card.locator(`#${id}`).fill(value);
            await expect.poll(() => readKoboldSetting(page, id)).toBe(Number(value));
            await expect(card.locator(`#${id}_counter`)).toHaveValue(value);
        }

        const singleline = section.locator('[data-sb-sampling-group="output"] [data-sb-sampling-control="#singleline"]');
        await expect(singleline).toBeVisible();
        await expect(singleline.locator('.ds-row-switch .ds-row-label')).toHaveText('Singleline');
        const singlelineHelp = singleline.locator('.ds-row-switch .ds-row-subtitle');
        await expect(singlelineHelp).toBeVisible();
        await expect(singlelineHelp).toHaveText(SINGLELINE_HELP);
        await expect(singlelineHelp).toHaveAttribute('data-i18n', 'Singleline_desc');
        const checkbox = singleline.locator('#singleline');
        const before = await readKoboldSetting(page, 'singleline');
        await checkbox.click();
        await expect.poll(() => readKoboldSetting(page, 'singleline')).toBe(!before);
        await expect(checkbox).toBeChecked({ checked: !before });

        const presets = page.locator('[data-sb-panel="prompting"]');
        await openPage(page, 'left:prompting');
        await expect(presets.locator('#smoothing_factor, #dynatemp_range, #dynatemp_exponent, #singleline')).toHaveCount(0);
        await expect(presets.getByText(/Smoothing Factor|Dynamic Temp\.|Singleline/)).toHaveCount(0);
        await expect(presets.locator('#kobold_api-settings .fa-circle-info:visible')).toHaveCount(0);
        // The wrappers that held the moved controls have no box when empty, so look for any shown element with nothing in it.
        const shownEmptyWrappers = await presets.locator('#kobold_api-settings').evaluate(settings => [...settings.querySelectorAll('div, span, small')]
            .filter(element => element.childElementCount === 0 && !element.textContent.trim() && element.checkVisibility())
            .map(element => element.className));
        expect(shownEmptyWrappers).toEqual([]);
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

for (const type of ['koboldcpp', 'ooba', 'llamacpp']) {
    test(`With the ${type} type, Presets keeps none of the sampler toolbar's help icons and the Sampling toolbar describes each button`, async ({ page }) => {
        await bootApp(page, { writes: 'stubbed', backend: 'textgenerationwebui', settings: settings => { settings.textgenerationwebui_settings.type = type; } });
        await openPage(page, 'left:prompting');
        const presets = page.locator('[data-sb-panel="prompting"]');
        await expect(presets.locator('.sb-prompting-group').first()).toBeVisible();
        await expect(page.locator('#textgenerationwebui_api-settings .fa-circle-info').filter({ visible: true })).toHaveCount(0);

        await openPage(page, 'left:sampling');
        const toolbar = page.locator('#sb-sampling-textgenerationwebui [data-sb-sampling-control="#samplerResetButton"]');
        await expect(toolbar.locator('#samplerResetButton')).toHaveAccessibleDescription('Set all samplers to their neutral/disabled state.');
        await expect(toolbar.locator('#samplerSelectButton')).toHaveAccessibleDescription('Customize displayed samplers or add custom samplers.');
    });
}

/** The items of the Presets column that show no text and no control: each would add a second group gap. */
const emptyPresetsItems = page => page.locator('#ai_response_configuration').evaluate(column => {
    const items = [];
    const collect = parent => {
        for (const child of parent.children) {
            const { display } = getComputedStyle(child);
            if (display === 'contents') collect(child);
            else if (display !== 'none') items.push(child);
        }
    };
    collect(column);
    const showsControl = item => [...item.querySelectorAll('input, select, textarea, button, .menu_button')].some(control => control.getClientRects().length > 0);
    return items.filter(item => !item.innerText.trim() && !showsControl(item)).map(item => item.id || item.className);
});

for (const backend of ['textgenerationwebui', 'kobold', 'novel', 'openai']) {
    test(`With ${backend}, the Presets column holds no empty upstream wrapper between its groups`, async ({ page }) => {
        await bootApp(page, { writes: 'stubbed', backend });
        await openPage(page, 'left:prompting');
        expect(await emptyPresetsItems(page)).toEqual([]);
    });
}
