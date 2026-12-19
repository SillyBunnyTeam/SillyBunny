import { expect, test } from '@playwright/test';
import { payload } from '../../support/helpers/preset-lorebook-dialogs.js';
import { TOAST_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/*
 * Selection Mode on the regex script lists, in place of upstream's Bulk Edit, and "Manage Regex Presets". The three script lists
 * share one mode; its actions mark the hidden Bulk Edit checkboxes and press the hidden upstream buttons, so upstream's own
 * confirmations and saves run. The presets' Manage window deletes presets from the settings and redraws the select.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(90_000);

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const NAMES = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'];
const PRESETS = [{ id: 'preset-one', name: 'Plain' }, { id: 'preset-two', name: 'Fancy' }, { id: 'preset-three', name: 'Gritty' }];

const script = (name, disabled = false) => ({
    id: `id-${name.toLowerCase()}`,
    scriptName: name,
    findRegex: `/${name}/g`,
    replaceString: '',
    trimStrings: [],
    placement: [2],
    disabled,
    markdownOnly: true,
    promptOnly: false,
    runOnEdit: false,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
});

/** @param {import('@playwright/test').Page} page */
async function boot(page) {
    await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok', version: payload(route.request())._version + 1 } }));
    await page.route(/\/api\/backends\/[^/]+\/status/, route => route.fulfill({ json: { error: true } }));
    await bootApp(page, {
        writes: 'stubbed',
        settings: settings => {
            settings.power_user.reduced_motion = false;
            settings.extension_settings.regex = NAMES.map(name => script(name, name === 'Delta'));
            settings.extension_settings.regex_presets = PRESETS.map((preset, index) => ({
                ...preset,
                isSelected: index === 0,
                global: NAMES.slice(0, 2).map(name => ({ id: script(name).id })),
                scoped: [],
                preset: [],
            }));
        },
    });
}

/** Opens the Regex page of the Extensions settings and waits for its lists. */
async function openRegex(page) {
    await openPage(page, 'right:extensions');
    const section = page.locator('#regex_container');
    if (!await section.isVisible()) await page.locator('[data-sb-subpage-row="regex_container"]').click();
    await expect(page.locator('#saved_regex_scripts .regex-script-label')).toHaveCount(NAMES.length);
    // The mode loads when the page is first shown, one module after another, which a cold server takes longer over than a click waits.
    await page.evaluate(async () => {
        await import('./scripts/extensions/regex/sillybunny-selection.js');
    });
}

const rows = page => page.locator('#regex_container .regex-script-label');
const row = (page, name) => page.locator('#regex_container .regex-script-label', { hasText: name }).first();
const nameOf = (page, name) => row(page, name).locator('.regex_script_name');
const block = page => page.locator('#regex_container .regex_settings');
const title = page => page.locator('.sb-regex-selection-header .sb-selection-title');
const alert = page => page.locator('dialog.popup.sb-popup-destructive-confirm:visible');
const action = (page, id) => page.locator(`.sb-regex-selection-bar [data-action-id="${id}"]`);
const savedScripts = page => page.evaluate(async () => {
    const { extension_settings } = await import('./scripts/extensions.js');
    return extension_settings.regex.map(({ scriptName, disabled }) => ({ scriptName, disabled }));
});

inEngines(() => {
    for (const viewport of VIEWPORTS) {
        test.describe(`regex scripts at ${viewport.width}px`, () => {
            test.beforeEach(async ({ page }) => {
                await page.setViewportSize(viewport);
                await boot(page);
                await openRegex(page);
            });

            test('a Select button takes the place of Bulk Edit, which stays in the page, hidden', async ({ page }) => {
                const select = page.locator('#regex_select_scripts');
                await expect(select).toBeVisible();
                await expect(select).toHaveText('Select');
                await expect(page.locator('label[for="regex_bulk_edit"]')).toBeHidden();
                await expect(page.locator('#regex_bulk_edit')).toHaveCount(1);
                await expect(page.locator('#regex_container .regex_bulk_operations')).toBeHidden();
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'false');
            });

            test('the Select button starts the mode, Ctrl+click and Shift+click select, and Cancel ends it', async ({ page }) => {
                await page.locator('#regex_select_scripts').click();
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'true');
                await expect(title(page)).toHaveText('0 selected');
                await nameOf(page, 'Beta').click({ modifiers: ['ControlOrMeta'] });
                await nameOf(page, 'Delta').click({ modifiers: ['Shift'] });
                await expect(title(page)).toHaveText('3 selected');
                await expect(page.locator('.sb-regex-selection-bar [data-action-id]')).toHaveText(['Enable', 'Disable', 'Move…', 'Export', 'Delete']);
                await page.locator('.sb-regex-selection-header .sb-selection-cancel').click();
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'false');
            });

            test('a cleared anchor clears click and keyboard ranges while other selected scripts stay selected', async ({ page }) => {
                const scripts = rows(page);
                const checked = () => scripts.evaluateAll(nodes => nodes.flatMap((node, index) => node.querySelector('.sb-selection-check:checked') ? [index] : []));
                await page.locator('#regex_select_scripts').click();
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'true');
                await page.locator('.sb-selection-select-all').click();

                await nameOf(page, 'Alpha').click();
                await nameOf(page, 'Gamma').click({ modifiers: ['Shift'] });
                expect(await checked()).toEqual([3, 4]);

                await nameOf(page, 'Alpha').click();
                await nameOf(page, 'Gamma').click({ modifiers: ['Shift'] });
                expect(await checked()).toEqual([0, 1, 2, 3, 4]);

                await nameOf(page, 'Alpha').click();
                await page.locator('#saved_regex_scripts .drag-handle').first().focus();
                await page.keyboard.press('Shift+ArrowDown');
                expect(await checked()).toEqual([2, 3, 4]);
            });

            test('a secondary click on a script starts the mode with it, because the rows have no menu', async ({ page }) => {
                await nameOf(page, 'Gamma').click({ button: 'right' });
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'true');
                await expect(title(page)).toHaveText('1 selected');
                await expect(row(page, 'Gamma').locator('.sb-selection-check')).toBeChecked();
            });

            test('Disable and Enable press the upstream buttons, which save the scripts', async ({ page }) => {
                await nameOf(page, 'Alpha').click({ button: 'right' });
                await nameOf(page, 'Beta').click();
                await action(page, 'disable').click();
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'false');
                expect(await savedScripts(page)).toEqual([
                    { scriptName: 'Alpha', disabled: true }, { scriptName: 'Beta', disabled: true }, { scriptName: 'Gamma', disabled: false },
                    { scriptName: 'Delta', disabled: true }, { scriptName: 'Epsilon', disabled: false },
                ]);

                await nameOf(page, 'Beta').click({ button: 'right' });
                await nameOf(page, 'Delta').click();
                await action(page, 'enable').click();
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'false');
                expect((await savedScripts(page)).map(item => item.disabled)).toEqual([true, false, false, false, false]);
            });

            test('Delete asks once with the count, Cancel keeps the scripts and the selection, and Delete removes them', async ({ page }) => {
                await nameOf(page, 'Beta').click({ button: 'right' });
                await nameOf(page, 'Delta').click({ modifiers: ['Shift'] });
                await action(page, 'delete').click();
                await expect(alert(page)).toContainText('Delete 3 regex scripts? This cannot be undone.');
                await expect(alert(page)).not.toContainText('Beta');
                await alert(page).getByRole('button', { name: 'Cancel', exact: true }).click();
                await expect(rows(page)).toHaveCount(NAMES.length);
                await expect(title(page)).toHaveText('3 selected');

                await action(page, 'delete').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveCount(2);
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'false');
                expect((await savedScripts(page)).map(item => item.scriptName)).toEqual(['Alpha', 'Epsilon']);
            });

            test('Delete of one script asks in the singular', async ({ page }) => {
                await nameOf(page, 'Epsilon').click({ button: 'right' });
                await action(page, 'delete').click();
                await expect(alert(page)).toContainText('Delete this regex script? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveCount(NAMES.length - 1);
            });

            test('Export downloads the selected scripts as one file', async ({ page }) => {
                await nameOf(page, 'Alpha').click({ button: 'right' });
                await nameOf(page, 'Gamma').click();
                const download = page.waitForEvent('download');
                await action(page, 'export').click();
                const file = await download;
                expect(file.suggestedFilename()).toMatch(/^regex-.*\.json$/);
                const scripts = JSON.parse(await (await import('node:fs/promises')).readFile(await file.path(), 'utf8'));
                expect(scripts.map(item => item.scriptName)).toEqual(['Alpha', 'Gamma']);
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'false');
            });

            test('Move… offers the lists the scripts can go to, and the choice asks upstream\'s question', async ({ page }) => {
                await nameOf(page, 'Alpha').click({ button: 'right' });
                await nameOf(page, 'Beta').click();
                await action(page, 'move').click();
                // No character is open, so a script cannot go to the Scoped list.
                const items = page.locator('.sb-action-menu:visible [role="menuitem"], .sb-action-sheet:visible [role="menuitem"]');
                await expect(items).toHaveText(['Move to preset scripts']);
                await items.first().click();
                const confirm = page.locator('dialog.popup:visible');
                await expect(confirm).toContainText('Are you sure you want to move the selected regex scripts to preset?');
                await confirm.getByRole('button', { name: 'Move', exact: true }).click();
                await expect(page.locator('#saved_preset_scripts .regex-script-label')).toHaveCount(2);
                await expect(page.locator('#saved_regex_scripts .regex-script-label')).toHaveCount(NAMES.length - 2);
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'false');
            });

            test('Shift with Arrow Down on a grip starts the mode with the range from where focus began', async ({ page }) => {
                await row(page, 'Alpha').locator('.drag-handle').focus();
                await page.keyboard.press('Shift+ArrowDown');
                await page.keyboard.press('Shift+ArrowDown');
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'true');
                await expect(title(page)).toHaveText('3 selected');
                await expect(row(page, 'Gamma').locator('.sb-selection-check')).toBeChecked();
                await expect(row(page, 'Delta').locator('.sb-selection-check')).not.toBeChecked();
            });

            test('Escape leaves the mode and the Menu key on a grip starts it', async ({ page }) => {
                const grip = row(page, 'Beta').locator('.drag-handle');
                await grip.focus();
                await page.keyboard.press('ContextMenu');
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'true');
                await expect(title(page)).toHaveText('1 selected');
                // The mode moves the focus to Cancel, so the grip takes it back for the next key.
                await grip.focus();
                await page.keyboard.press('Space');
                await expect(title(page)).toHaveText('0 selected');
                await page.keyboard.press('Escape');
                await expect(block(page)).toHaveAttribute('data-selection-mode', 'false');
            });
        });
    }

    test.describe('on a phone', () => {
        test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

        test('a long press on a script starts the mode with it, and a long press on its grip does not', async ({ page }) => {
            await boot(page);
            await openRegex(page);
            const target = nameOf(page, 'Gamma');
            await row(page, 'Gamma').locator('.drag-handle').dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 20, clientY: 200 });
            await expect(block(page)).toHaveAttribute('data-selection-mode', 'false');
            await row(page, 'Gamma').locator('.drag-handle').dispatchEvent('pointerup', { pointerType: 'touch', pointerId: 1 });

            await target.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 100, clientY: 200 });
            await expect(block(page)).toHaveAttribute('data-selection-mode', 'true');
            await target.dispatchEvent('pointerup', { pointerType: 'touch', pointerId: 2 });
            await target.dispatchEvent('click');
            await expect(title(page)).toHaveText('1 selected');
        });
    });

    for (const viewport of VIEWPORTS) {
        test.describe(`regex presets at ${viewport.width}px`, () => {
            test.beforeEach(async ({ page }) => {
                await page.setViewportSize(viewport);
                await boot(page);
                await openRegex(page);
            });

            /** The select row of the Regex Presets block, which ends with the footer item that opens the window. */
            const presetRow = page => page.locator('#regex_container .ds-row', { has: page.locator('#regex_presets') });
            const windowRows = page => page.locator('.sb-manage-row');
            const chosenName = page => page.locator('#regex_presets').evaluate(select => select.selectedOptions[0]?.textContent.trim());
            const savedPresets = page => page.evaluate(async () => (await import('./scripts/extensions.js')).extension_settings.regex_presets.map(({ id, isSelected }) => ({ id, isSelected })));

            async function openManage(page, { preload = true } = {}) {
                if (preload) await page.evaluate(async () => {
                    await import('./scripts/sillybunny-manage/manage-window.js');
                    await import('./scripts/sillybunny-manage/adapters/regex-presets.js');
                    await import('./scripts/sillybunny-manage/run-action.js');
                });
                await presetRow(page).locator('.ds-select-row__trigger').click();
                const items = page.locator('.sb-picker__footer-item:visible');
                await expect(items.last()).toHaveText('Manage Regex Presets');
                await items.last().click();
                await expect(windowRows(page).first()).toBeVisible();
            }

            test('the footer item opens the window with every preset and Delete as the only action', async ({ page }) => {
                await openManage(page);
                await expect(page.locator('.sb-dialog-host[open] .sb-dialog__title')).toHaveText('Regex Presets');
                await expect(windowRows(page)).toHaveText(PRESETS.map(preset => preset.name));
                await windowRows(page).filter({ hasText: 'Fancy' }).click({ modifiers: ['ControlOrMeta'], position: { x: 200, y: 10 } });
                await expect(page.locator('.sb-manage-window__selection-bar [data-action-id]')).toHaveCount(1);
                await expect(page.locator('[data-action-id="delete"]')).toBeVisible();
            });

            test('the first Shift+click selects the range from the active regex preset on a cold page', async ({ page }) => {
                await openManage(page, { preload: false });
                await windowRows(page).filter({ hasText: 'Gritty' }).click({ modifiers: ['Shift'], position: { x: 200, y: 10 } });
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('3 selected');
            });

            test('Delete asks once with the count, and the select and the settings lose the presets', async ({ page }) => {
                await openManage(page);
                await windowRows(page).filter({ hasText: 'Fancy' }).click({ modifiers: ['ControlOrMeta'], position: { x: 200, y: 10 } });
                await windowRows(page).filter({ hasText: 'Gritty' }).click({ modifiers: ['Shift'], position: { x: 200, y: 10 } });
                await page.locator('[data-action-id="delete"]').click();
                await expect(alert(page)).toContainText('Delete 2 regex presets? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Cancel', exact: true }).click();
                await expect(windowRows(page)).toHaveCount(PRESETS.length);

                await page.locator('[data-action-id="delete"]').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(windowRows(page)).toHaveText(['Plain']);
                expect(await savedPresets(page)).toEqual([{ id: 'preset-one', isSelected: true }]);
                await expect(page.locator('#regex_presets option')).toHaveText(['Plain']);
                await expect(page.locator(TOAST_SELECTOR).filter({ hasText: /could not/i })).toHaveCount(0);
            });

            test('deleting the selected preset moves the selection to the first and applies it', async ({ page }) => {
                await page.locator('#regex_presets').evaluate(async select => {
                    select.value = 'preset-two';
                    select.dispatchEvent(new CustomEvent('change', { detail: { fromSlashCommand: true } }));
                });
                await expect.poll(() => chosenName(page)).toBe('Fancy');
                await openManage(page);
                await expect(windowRows(page).filter({ hasText: 'Fancy' })).toHaveAttribute('aria-current', 'true');
                await windowRows(page).filter({ hasText: 'Fancy' }).locator('.sb-manage-row__remove').click();
                await expect(alert(page)).toContainText('Delete this regex preset? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(windowRows(page)).toHaveText(['Plain', 'Gritty']);
                await expect.poll(() => chosenName(page)).toBe('Plain');
                expect(await savedPresets(page)).toEqual([{ id: 'preset-one', isSelected: true }, { id: 'preset-three', isSelected: false }]);
                // The first preset enables Alpha and Beta only, which applying it saved to the scripts, with the scripts it names last.
                expect(await savedScripts(page)).toEqual([
                    { scriptName: 'Gamma', disabled: true }, { scriptName: 'Delta', disabled: true }, { scriptName: 'Epsilon', disabled: true },
                    { scriptName: 'Alpha', disabled: false }, { scriptName: 'Beta', disabled: false },
                ]);
            });

            test('deleting a preset that is not selected leaves the scripts as they are', async ({ page }) => {
                const before = await savedScripts(page);
                await openManage(page);
                await windowRows(page).filter({ hasText: 'Gritty' }).locator('.sb-manage-row__remove').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(windowRows(page)).toHaveText(['Plain', 'Fancy']);
                expect(await savedScripts(page)).toEqual(before);
                await expect.poll(() => chosenName(page)).toBe('Plain');
            });
        });
    }
});
