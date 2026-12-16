import { expect, test } from '@playwright/test';
import { bootConnectionDialogs, openConnectionDialog } from '../../support/helpers/connection-manager-dialogs.js';
import { closePopups, expectOpensAtFinalSize, installOpeningSampler, MOTION } from '../../support/helpers/dialog-opening.js';
import { bootMiscDialogs, MISC_VIEWPORTS, openMiscDialog } from '../../support/helpers/misc-dialogs.js';
import { bootPresetLorebookDialogs, openPresetLorebookDialog } from '../../support/helpers/preset-lorebook-dialogs.js';
import { bootUtilityDialogs, openUtilityDialog, UTILITY_SURFACES } from '../../support/helpers/utility-dialogs.js';
import { bootWindowContentDialogs, openAccountProfile, openAdminPanel } from '../../support/helpers/window-content-dialogs.js';
import { bootWindowDialogs, openApiKeyManager, openDataBank, openRegex } from '../../support/helpers/window-dialogs.js';
import { bootWindowToolsDialogs, currentToolPopup } from '../../support/helpers/window-tools-dialogs.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/*
 * These checks keep motion on. With reduced motion, Popup runs `onOpen` in the same task as `show()`, so a dialog
 * that changes its layout in `onOpen` still looks correct.
 */
test.setTimeout(240000);

// The shape of the rule in the Moonlit Echoes theme: `all` also animates `flex-grow` and `width`.
const THEME_TRANSITION = '.menu_button { transition: all 0.5s ease; }';
// Each label fits a 300px Alert when the opening scale of 0.8 shrinks it, and does not fit at full size.
const LONG_LABEL = 'A response wide label';

inEngines(() => {
    for (const viewport of MISC_VIEWPORTS) {
        const size = `${viewport.width}x${viewport.height}`;

        test(`Utility dialogs open at their final size at ${size}`, async ({ page }) => {
            await bootUtilityDialogs(page, viewport, MOTION);
            await installOpeningSampler(page);
            for (const surface of UTILITY_SURFACES.filter(name => name !== 'regex')) {
                await expectOpensAtFinalSize(page, surface, () => openUtilityDialog(page, surface));
            }
        });

        test(`Form dialogs open at their final size at ${size}`, async ({ page }) => {
            await bootMiscDialogs(page, viewport, MOTION);
            await installOpeningSampler(page);
            for (const surface of ['styles', 'media', 'css', 'screenshot', 'install', 'branch']) {
                await expectOpensAtFinalSize(page, surface, () => openMiscDialog(page, surface));
            }
        });

        test(`Connection profile dialogs open at their final size at ${size}`, async ({ page }) => {
            await bootConnectionDialogs(page, viewport, MOTION);
            await installOpeningSampler(page);
            for (const surface of ['create', 'edit', 'view', 'delete', 'folders']) {
                await expectOpensAtFinalSize(page, surface, () => openConnectionDialog(page, surface));
            }
        });

        test(`Preset and Lorebook dialogs open at their final size at ${size}`, async ({ page }) => {
            await bootPresetLorebookDialogs(page, viewport, MOTION);
            await installOpeningSampler(page);
            for (const surface of ['export', 'import', 'delete', 'batch', 'sorting', 'chat', 'persona', 'character']) {
                await expectOpensAtFinalSize(page, surface, () => openPresetLorebookDialog(page, surface));
            }
        });

        test(`Windows open at their final size at ${size}`, async ({ page }) => {
            await bootWindowDialogs(page, viewport, MOTION);
            await installOpeningSampler(page);
            await expectOpensAtFinalSize(page, 'Data Bank', () => openDataBank(page));
            await expectOpensAtFinalSize(page, 'API keys', () => openApiKeyManager(page));
            await expectOpensAtFinalSize(page, 'Regex editor', () => openRegex(page, 'editor'));
        });

        test(`Account and admin Windows open at their final size at ${size}`, async ({ page }) => {
            await bootWindowContentDialogs(page, viewport, { ...MOTION, admin: true });
            await installOpeningSampler(page);
            await expectOpensAtFinalSize(page, 'Account', () => openAccountProfile(page));
            await expectOpensAtFinalSize(page, 'Admin', () => openAdminPanel(page));
            await expectOpensAtFinalSize(page, 'Snapshots', async () => {
                await page.locator('[data-sb-panel="data-security"] #settings_snapshots_button').click();
                await page.locator('dialog.popup[open] .snapshotList').waitFor();
            });
        });

        test(`Tool Windows open at their final size at ${size}`, async ({ page }) => {
            await bootWindowToolsDialogs(page, viewport, MOTION);
            await installOpeningSampler(page);
            await expectOpensAtFinalSize(page, 'Extensions', async () => {
                await openPage(page, 'right:extensions');
                await page.locator('#extensions_details').click();
                await currentToolPopup(page, '.extensions_info');
            });
            await expectOpensAtFinalSize(page, 'Data Maid', async () => {
                await openPage(page, 'right:interface');
                await page.locator('#data_maid_button').click();
                await currentToolPopup(page, '.dataMaidDialog');
            });
        });

        test(`A theme transition does not animate the Alert responses at ${size}`, async ({ page }) => {
            await bootUtilityDialogs(page, viewport, MOTION);
            await page.addStyleTag({ content: THEME_TRANSITION });
            await installOpeningSampler(page);
            await expectOpensAtFinalSize(page, 'Add Secret', () => openUtilityDialog(page, 'secret'));
            await expectOpensAtFinalSize(page, 'confirm', () => page.evaluate(async () => {
                const { Popup } = await import('/scripts/popup.js');
                void Popup.show.confirm('Heading', 'Body');
            }));
        });

        test(`A theme transition does not animate the shared Alert responses at ${size}`, async ({ page }) => {
            await bootMiscDialogs(page, viewport, MOTION);
            await page.addStyleTag({ content: THEME_TRANSITION });
            const widths = await page.evaluate(async () => {
                const { openAlert } = await import('/scripts/sillybunny-editor/dialog.js');
                void openAlert({ heading: 'Heading', responses: [{ id: 'cancel', label: 'Cancel' }, { id: 'ok', label: 'OK' }] });
                const response = document.querySelector('.sb-dialog__response');
                const frames = [response.offsetWidth];
                for (let frame = 0; frame < 20; frame++) {
                    await new Promise(resolve => requestAnimationFrame(resolve));
                    frames.push(response.offsetWidth);
                }
                return frames;
            });
            expect(Math.max(...widths) - Math.min(...widths), `widths: ${widths.join(' ')}`).toBeLessThanOrEqual(1);
        });
    }

    test('A content-sized Window on a phone keeps no empty space after onOpening', async ({ page }) => {
        await bootMiscDialogs(page, MISC_VIEWPORTS[1], MOTION);
        await installOpeningSampler(page);
        await expectOpensAtFinalSize(page, 'Window', () => page.evaluate(async () => {
            const { Popup, POPUP_TYPE } = await import('/scripts/popup.js');
            void new Popup('<div class="tall" style="height: 400px"></div>', POPUP_TYPE.TEXT, '', {
                tier: 'window',
                size: 'content',
                onOpening: popup => { popup.content.querySelector('.tall').style.height = '100px'; },
            }).show();
        }), { keepOpen: true });
        expect(await page.locator('dialog.popup[open]').evaluate(dlg => dlg.offsetHeight)).toBeLessThan(400);
        await closePopups(page);
    });

    test('Alert responses stack from their full width during the opening animation', async ({ page }) => {
        await bootMiscDialogs(page, MISC_VIEWPORTS[0], MOTION);
        const { popup, shared } = await page.evaluate(async label => {
            const { Popup } = await import('/scripts/popup.js');
            const { openAlert } = await import('/scripts/sillybunny-editor/dialog.js');
            void Popup.show.confirm('Heading', 'Body', { okButton: label, cancelButton: label });
            const opened = Popup.util.popups.at(-1);
            const popupStacked = opened.buttonControls.classList.contains('is-stacked');
            await opened.completeCancelled();
            void openAlert({ heading: 'Heading', responses: [{ id: 'cancel', label }, { id: 'ok', label }] });
            return { popup: popupStacked, shared: document.querySelector('.sb-dialog__responses').classList.contains('is-stacked') };
        }, LONG_LABEL);
        expect({ popup, shared }).toEqual({ popup: true, shared: true });
    });
});
