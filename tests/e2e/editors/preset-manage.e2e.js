import { expect, test } from '@playwright/test';
import { payload } from '../../support/helpers/preset-lorebook-dialogs.js';
import { TOAST_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/*
 * "Manage Presets" and "Manage Templates": the last footer item of a preset drop-down opens the window of that kind, where
 * Ctrl+click and Shift+click select presets, one alert states the count, and each preset is deleted with its own request.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(90_000);

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const NAMES = ['Default', 'Atlas', 'Bestiary', 'Codex', 'Dossier', 'Ephemera'];
/** The Text Completion presets with the temperature of each. One name has two spaces in a row, which a drop-down shows as one. */
const TEMPERATURES = { Alpha: 0.5, 'Two  spaces': 0.7, Middle: 0.9, Last: 1.9 };

/** The names that `/api/presets/delete` was asked for, and the presets that it refuses to delete. */
let deleteRequests;
let refused;

/**
 * @param {import('@playwright/test').Page} page
 * @param {'openai' | 'kobold' | 'textgenerationwebui'} backend
 */
async function boot(page, backend) {
    deleteRequests = [];
    refused = new Set();
    await page.route('**/api/presets/delete', route => {
        const request = payload(route.request());
        deleteRequests.push(request.name);
        return refused.has(request.name) ? route.fulfill({ status: 500, body: 'refused' }) : route.fulfill({ body: 'OK' });
    });
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok', version: payload(route.request())._version + 1 } }));
    await page.route(/\/api\/backends\/[^/]+\/status/, route => route.fulfill({ json: { error: true } }));
    await bootApp(page, {
        writes: 'stubbed',
        backend,
        settings: (settings, answer) => {
            settings.power_user.reduced_motion = false;
            settings.power_user.sb_preset_autosave = false;
            if (backend === 'openai') {
                settings.oai_settings.chat_completion_source = 'openai';
                settings.oai_settings.preset_settings_openai = 'Default';
                answer.openai_settings = NAMES.map(() => answer.openai_settings[answer.openai_setting_names.indexOf('Default')]);
                answer.openai_setting_names = [...NAMES];
            }
            if (backend === 'kobold') {
                answer.koboldai_settings = NAMES.slice(1).map(() => answer.koboldai_settings[0]);
                answer.koboldai_setting_names = NAMES.slice(1);
            }
            if (backend === 'textgenerationwebui') {
                const base = JSON.parse(answer.textgenerationwebui_presets[0]);
                answer.textgenerationwebui_presets = Object.values(TEMPERATURES).map(temp => JSON.stringify({ ...base, temp }));
                answer.textgenerationwebui_preset_names = Object.keys(TEMPERATURES);
                Object.assign(settings.textgenerationwebui_settings ??= {}, { preset: 'Alpha', temp: TEMPERATURES.Alpha });
            }
        },
    });
}

const rows = page => page.locator('.sb-manage-row');
const row = (page, name) => page.locator('.sb-manage-row', { hasText: name }).first();
const alert = page => page.locator('dialog.popup.sb-popup-destructive-confirm:visible');
const title = page => page.locator('.sb-dialog-host[open] .sb-dialog__title');
/** A press away from the controls at the ends of a row. */
const pressAt = { position: { x: 200, y: 10 } };

/** The row of the Preset select of the backend, or of the template group with this heading. */
const presetRow = (page, heading) => page.locator('[data-sb-panel="prompting"] [data-sb-preset-row]:visible', {
    has: page.locator('.ds-row-label', { hasText: heading ?? /^Preset$/ }),
});

async function openManage(page, rowLocator, footerLabel, { preload = true } = {}) {
    await openPage(page, 'left:prompting');
    // The window and its adapter load on first use, one module after another. Cold pages on one server take longer than an
    // expectation waits for that chain, and the loading is not what these tests check, so it is done first.
    if (preload) await page.evaluate(async () => {
        await import('./scripts/sillybunny-manage/manage-window.js');
        await import('./scripts/sillybunny-manage/adapters/presets.js');
        await import('./scripts/sillybunny-manage/run-action.js');
        await import('./scripts/sillybunny-manage/adapters/index.js');
        await import('./scripts/sillybunny-manage/export-files.js');
    });
    await rowLocator.locator('.ds-select-row__trigger').click();
    const items = page.locator('.sb-picker__footer-item:visible');
    await expect(items.last()).toHaveText(footerLabel);
    await items.last().click();
    await expect(rows(page).first()).toBeVisible();
}

const chosenName = (page, selector) => page.locator(selector).evaluate(select => select.selectedOptions[0]?.textContent.trim());

inEngines(() => {
    for (const viewport of VIEWPORTS) {
        test.describe(`${viewport.width}px`, () => {
            test.beforeEach(async ({ page }) => {
                await page.setViewportSize(viewport);
            });

            test('Chat Completion presets: the footer item opens the window with every preset and Delete as the only action', async ({ page }) => {
                await boot(page, 'openai');
                await openManage(page, presetRow(page), 'Manage Presets');
                await expect(title(page)).toHaveText('Chat Completion Presets');
                await expect(rows(page)).toHaveText(NAMES);
                await expect(page.locator('.sb-picker:visible, .sb-picker-sheet:visible')).toHaveCount(0);

                await row(page, 'Atlas').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await expect(page.locator('.sb-manage-window__selection-bar [data-action-id]')).toHaveCount(1);
                await expect(page.locator('[data-action-id="delete"]')).toBeVisible();
            });

            test('the first Shift+click selects the range from the active preset on a cold page', async ({ page }) => {
                await boot(page, 'openai');
                await openManage(page, presetRow(page), 'Manage Presets', { preload: false });
                await row(page, 'Dossier').click({ ...pressAt, modifiers: ['Shift'] });
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('5 selected');
            });

            test('Ctrl+click and Shift+click take three of six, Cancel sends no request, and Delete sends one for each', async ({ page }) => {
                await boot(page, 'openai');
                await openManage(page, presetRow(page), 'Manage Presets');
                await row(page, 'Bestiary').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Dossier').click({ ...pressAt, modifiers: ['Shift'] });
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('3 selected');

                await page.locator('[data-action-id="delete"]').click();
                await expect(alert(page)).toContainText('Delete 3 presets? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Cancel', exact: true }).click();
                expect(deleteRequests).toEqual([]);
                await expect(rows(page)).toHaveCount(NAMES.length);

                await page.locator('[data-action-id="delete"]').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveText(['Default', 'Atlas', 'Ephemera']);
                expect([...deleteRequests].sort()).toEqual(['Bestiary', 'Codex', 'Dossier']);
            });

            test('a preset that the server refuses is reported once and stays selected in its row, and every preset gets its own request', async ({ page }) => {
                await boot(page, 'openai');
                refused.add('Codex');
                await openManage(page, presetRow(page), 'Manage Presets');
                await row(page, 'Bestiary').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Dossier').click({ ...pressAt, modifiers: ['Shift'] });
                await page.locator('[data-action-id="delete"]').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(page.locator(TOAST_SELECTOR)).toHaveCount(1);
                await expect(page.locator(TOAST_SELECTOR)).toContainText('1 of 3 presets could not be deleted');
                expect([...deleteRequests].sort()).toEqual(['Bestiary', 'Codex', 'Dossier']);
                await expect(rows(page)).toHaveText(['Default', 'Atlas', 'Codex', 'Ephemera']);
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('1 selected');
                await expect(row(page, 'Codex').locator('.sb-selection-check')).toBeChecked();
            });

            test('the preset in use stays in use when the server refuses to delete it', async ({ page }) => {
                await boot(page, 'openai');
                refused.add('Default');
                await openManage(page, presetRow(page), 'Manage Presets');
                await row(page, 'Default').locator('.sb-manage-row__remove').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(page.locator(TOAST_SELECTOR).filter({ hasText: '1 of 1 presets could not be deleted' })).toHaveCount(1);
                await expect(row(page, 'Default')).toHaveAttribute('aria-current', 'true');
                expect(await chosenName(page, '#settings_preset_openai')).toBe('Default');
            });

            test('a preset with two spaces in its name is deleted, and the last preset keeps its own values', async ({ page }) => {
                await boot(page, 'textgenerationwebui');
                await openManage(page, presetRow(page), 'Manage Presets');
                await row(page, 'Two spaces').locator('.sb-manage-row__remove').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveText(['Alpha', 'Middle', 'Last']);
                expect(deleteRequests).toEqual(['Two  spaces']);

                await row(page, 'Last').click(pressAt);
                await expect.poll(() => page.evaluate(async () => (await import('./scripts/textgen-settings.js')).textgenerationwebui_settings.temp)).toBe(TEMPERATURES.Last);
            });

            test('the Delete of the Preset Menu keeps a preset that the server refuses', async ({ page }) => {
                await boot(page, 'textgenerationwebui');
                refused.add('Alpha');
                await openPage(page, 'left:prompting');
                await presetRow(page).getByRole('button', { name: 'Preset Menu', exact: true }).click();
                await page.getByRole('menuitem', { name: 'Delete…' }).click();
                await page.locator('dialog.popup:visible .popup-button-ok').click();
                await expect(page.locator(TOAST_SELECTOR).filter({ hasText: 'Preset was not deleted from server' })).toHaveCount(1);
                expect(deleteRequests).toEqual(['Alpha']);
                expect(await chosenName(page, '#settings_preset_textgenerationwebui')).toBe('Alpha');
                expect(await page.locator('#settings_preset_textgenerationwebui option').allTextContents()).toEqual(Object.keys(TEMPERATURES));
            });

            test('the remove button of a row asks about one preset', async ({ page }) => {
                await boot(page, 'openai');
                await openManage(page, presetRow(page), 'Manage Presets');
                await row(page, 'Atlas').locator('.sb-manage-row__remove').click();
                await expect(alert(page)).toContainText('Delete this preset? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveText(['Default', 'Bestiary', 'Codex', 'Dossier', 'Ephemera']);
                expect(deleteRequests).toEqual(['Atlas']);
            });

            test('pressing a row chooses that preset and closes the window', async ({ page }) => {
                await boot(page, 'openai');
                await openManage(page, presetRow(page), 'Manage Presets');
                await row(page, 'Codex').click(pressAt);
                await expect(page.locator('.sb-dialog-host[open]')).toHaveCount(0);
                await expect.poll(() => chosenName(page, '#settings_preset_openai')).toBe('Codex');
            });

            test('deleting the chosen preset moves the choice to the first preset, as the single Delete does', async ({ page }) => {
                await boot(page, 'openai');
                await openManage(page, presetRow(page), 'Manage Presets');
                await row(page, 'Codex').click(pressAt);
                await expect.poll(() => chosenName(page, '#settings_preset_openai')).toBe('Codex');

                await openManage(page, presetRow(page), 'Manage Presets');
                await expect(row(page, 'Codex')).toHaveAttribute('aria-current', 'true');
                await row(page, 'Codex').locator('.sb-manage-row__remove').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveText(['Default', 'Atlas', 'Bestiary', 'Dossier', 'Ephemera']);
                await expect.poll(() => chosenName(page, '#settings_preset_openai')).toBe('Default');
                await expect.poll(() => page.evaluate(async () => (await import('./scripts/openai.js')).oai_settings.preset_settings_openai)).toBe('Default');
            });

            test('the built-in Default of Kobold shows why it cannot be selected, and Export of one preset and of several downloads', async ({ page }) => {
                await boot(page, 'kobold');
                await openManage(page, presetRow(page), 'Manage Presets');
                await expect(title(page)).toHaveText('Kobold Presets');
                const builtIn = row(page, 'GUI KoboldAI Settings');
                await expect(builtIn).toContainText('Built-in');
                await expect(builtIn.locator('.sb-manage-row__remove')).toHaveCount(0);

                await row(page, 'Atlas').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await builtIn.click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('1 selected');
                await page.locator('.sb-dialog__selection-select-all').click();
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText(`${NAMES.length - 1} selected`);

                // A finished export ends the mode, so the presets are taken again for each export.
                await page.locator('.sb-dialog__selection-cancel').click();
                await row(page, 'Atlas').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                const single = page.waitForEvent('download');
                await page.locator('[data-action-id="export"]').click();
                expect((await single).suggestedFilename()).toBe('Atlas.json');

                await row(page, 'Atlas').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Codex').click(pressAt);
                const several = page.waitForEvent('download');
                await page.locator('[data-action-id="export"]').click();
                // WebKit suggests a name with an underscore for each space.
                expect((await several).suggestedFilename()).toMatch(/^Kobold[ _]Presets\.zip$/);
            });

            test('a template drop-down ends with Manage Templates, and the alert says template', async ({ page }) => {
                await boot(page, 'textgenerationwebui');
                await openManage(page, presetRow(page, /^Instruct Template$/), 'Manage Templates');
                await expect(title(page)).toHaveText('Instruct Template');
                const names = await rows(page).locator('.ds-entity-row__title').allTextContents();
                expect(names.length).toBeGreaterThan(2);

                await rows(page).nth(0).click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await rows(page).nth(1).click(pressAt);
                await page.locator('[data-action-id="delete"]').click();
                await expect(alert(page)).toContainText('Delete 2 templates? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Cancel', exact: true }).click();
                expect(deleteRequests).toEqual([]);
            });

            test('System Prompt offers Manage Presets, and the three templates Manage Templates', async ({ page }) => {
                await boot(page, 'textgenerationwebui');
                await openPage(page, 'left:prompting');
                for (const [heading, label, windowTitle] of [
                    ['System Prompt', 'Manage Presets', 'System Prompt'],
                    ['Context Template', 'Manage Templates', 'Context Template'],
                    ['Reasoning Template', 'Manage Templates', 'Reasoning Template'],
                ]) {
                    await openManage(page, presetRow(page, new RegExp(`^${heading}$`)), label);
                    await expect(title(page)).toHaveText(windowTitle);
                    await page.keyboard.press('Escape');
                    await expect(page.locator('.sb-dialog-host[open]')).toHaveCount(0);
                }
            });
        });
    }
});
