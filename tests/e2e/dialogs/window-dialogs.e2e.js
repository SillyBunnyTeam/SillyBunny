import { expect, test } from '@playwright/test';
import {
    ATTACHMENT_COUNT, ATTACHMENT_TEXT, SECRET_COUNT, SECRET_SENTINEL, WINDOW_VIEWPORTS,
    bootWindowDialogs, captureWindowSurface, currentPopup, expectDebuggerScrollers,
    expectInsideBody, expectNoSecretLeaks, expectParentRestored, expectPushedPage,
    expectWindow, openApiKeyManager, openDataBank, openRegex,
} from '../../support/helpers/window-dialogs.js';
import { copiedText, suggestedName, trackClipboard } from '../../support/helpers/browser-neutral.js';
import { expectSharedDialogEntryStyles } from '../../support/helpers/dialog-entry-parity.js';
import { expectArrowKeysMoveBetweenRows } from '../../support/helpers/menu-keys.js';
import { expectRowMenuStartsSelection } from '../../support/helpers/row-menu-select.js';
import { inEngines } from '../../support/engines.js';

test.setTimeout(90000);

async function readExtensions(page) {
    return page.evaluate(async () => {
        const { extension_settings } = await import('/scripts/extensions.js');
        return { attachments: extension_settings.attachments, regex: extension_settings.regex };
    });
}

inEngines(() => {
    for (const viewport of WINDOW_VIEWPORTS) {
        const size = `${viewport.width}×${viewport.height}`;

        test(`a rule of the Regex debugger takes the keyboard and moves with Alt and the arrow keys at ${size}`, async ({ page }) => {
            await bootWindowDialogs(page, viewport);
            const debuggerPopup = await openRegex(page, 'debugger');
            const rules = debuggerPopup.locator('#regex_debugger_rules_global > .regex-debugger-rule');
            const names = () => rules.locator('.rule-name').allTextContents();
            const first = rules.first();
            await expect(first).toHaveAttribute('tabindex', '0');
            const before = await names();
            await first.focus();
            await expect(first).toBeFocused();
            await page.keyboard.press('Alt+ArrowDown');
            await expect.poll(names).toEqual([before[1], before[0], ...before.slice(2)]);
            await expect(rules.nth(1)).toBeFocused();
            await expect(page.locator('.sb-reorder-status').last()).toContainText(before[0]);
            await page.keyboard.press('Alt+Home');
            await expect.poll(names).toEqual(before);
        });
    }

    test('Regex debugger keeps its two-column rows coherent at 1024×768', async ({ page }) => {
        const viewport = { width: 1024, height: 768, presentation: 'floating' };
        await bootWindowDialogs(page, viewport);
        const debuggerPopup = await openRegex(page, 'debugger');
        await expectWindow(debuggerPopup, viewport);
        const checks = await debuggerPopup.locator('.regex-debugger-rule').evaluateAll(rules => rules.map(rule => {
            const list = rule.closest('.sortable-list').getBoundingClientRect();
            const row = rule.getBoundingClientRect();
            const regex = rule.querySelector('.rule-regex');
            const scope = rule.querySelector('.rule-scope');
            const handle = rule.querySelector('.handle').getBoundingClientRect();
            const editStyle = getComputedStyle(rule.querySelector('.edit_rule'));
            const lineHeight = node => parseFloat(getComputedStyle(node).lineHeight) || node.getBoundingClientRect().height;
            return regex.getClientRects().length === 1
            && regex.getBoundingClientRect().height <= lineHeight(regex) * 1.5
            && scope.getClientRects().length === 1
            && scope.getBoundingClientRect().height <= lineHeight(scope) * 1.5
            && row.right <= list.right + 1
            && handle.left - list.left <= 16
            && (editStyle.backgroundColor === 'transparent' || editStyle.backgroundColor === 'rgba(0, 0, 0, 0)');
        }));
        expect(checks.every(Boolean)).toBe(true);
        await debuggerPopup.locator('.popup-content').evaluate(node => { node.scrollTop = 0; });
        await captureWindowSurface(page, viewport, 'regex-debugger');
    });

    test.describe('coarse-pointer window header targets', () => {
        test.use({ hasTouch: true });
        for (const viewport of WINDOW_VIEWPORTS) {
            test(`keeps Data Bank Close at 44×44 at ${viewport.width}×${viewport.height}`, async ({ page }) => {
                await bootWindowDialogs(page, viewport);
                const manager = await openDataBank(page);
                const close = await manager.locator('.popup-button-close').boundingBox();
                expect(close).toMatchObject({ width: 44, height: 44 });
                await expect(manager.locator('.sb-data-bank-sort')).toBeVisible();
            });

            test(`keeps API Keys Add and Close at 44×44 with 6px spacing at ${viewport.width}×${viewport.height}`, async ({ page }) => {
                await bootWindowDialogs(page, viewport);
                const manager = await openApiKeyManager(page);
                const add = await manager.locator('.sb-dialog__header [data-action="add-secret"]').boundingBox();
                const close = await manager.locator('.popup-button-close').boundingBox();
                expect(add).toMatchObject({ width: 44, height: 44 });
                expect(close).toMatchObject({ width: 44, height: 44 });
                expect(Math.round(close.x - (add.x + add.width))).toBe(6);
            });
        }
    });

    test('Settled dialog.popup keeps SillyTavern-Tooltips aligned in normal and flipped placements', async ({ page }) => {
        const viewport = { width: 1440, height: 900, presentation: 'floating' };
        await bootWindowDialogs(page, viewport);
        const manager = await openApiKeyManager(page);
        await expectWindow(manager, viewport);

        // Mirror SillyTavern-Tooltips' fixed-position rules so this guards against the dialog backdrop-filter offset regression without needing the third-party extension installed.
        await page.addStyleTag({
            content: `
            .sttt--tooltip {
                position: fixed;
                left: calc((var(--left) - var(--layer-left)) * 1px);
                top: calc((var(--top) - var(--layer-top)) * 1px);
                max-width: 50vw;
                padding: 4px 8px;
                pointer-events: none;
            }
            .sttt--tooltip.sttt--flip-h {
                left: unset;
                right: calc((var(--right) - var(--layer-left)) * 1px);
            }
            .sttt--tooltip.sttt--flip-v {
                top: unset;
                bottom: calc((var(--bottom) - var(--layer-top)) * 1px);
            }
        `,
        });

        const measurements = await manager.evaluate(dlg => {
            const layer = dlg.getBoundingClientRect();
            const tt = document.createElement('div');
            tt.className = 'sttt--tooltip sttt--active';
            tt.textContent = 'Add Secret';
            tt.style.setProperty('--layer-left', `${layer.left}`);
            tt.style.setProperty('--layer-top', `${layer.top}`);
            dlg.append(tt);

            const normalCursor = { x: 700, y: 200 };
            tt.style.setProperty('--left', `${normalCursor.x + 10}`);
            tt.style.setProperty('--top', `${normalCursor.y + 15}`);
            const normalRect = tt.getBoundingClientRect();

            const flippedCursor = { x: 1410, y: 885 };
            tt.style.setProperty('--right', `${window.innerWidth - flippedCursor.x}`);
            tt.style.setProperty('--bottom', `${window.innerHeight - flippedCursor.y}`);
            tt.classList.add('sttt--flip-h', 'sttt--flip-v');
            const flippedRect = tt.getBoundingClientRect();

            tt.remove();
            return {
                layerLeft: layer.left,
                layerTop: layer.top,
                backdropFilter: getComputedStyle(dlg).backdropFilter,
                normalDeltaX: Math.round(normalRect.left - normalCursor.x),
                normalDeltaY: Math.round(normalRect.top - normalCursor.y),
                flippedDeltaRight: Math.round(flippedRect.right - flippedCursor.x),
                flippedDeltaBottom: Math.round(flippedRect.bottom - flippedCursor.y),
            };
        });

        expect(measurements.layerLeft).toBeGreaterThan(50);
        expect(measurements.layerTop).toBeGreaterThan(20);
        expect(measurements.backdropFilter).toBe('none');
        expect(measurements.normalDeltaX).toBe(10);
        expect(measurements.normalDeltaY).toBe(15);
        expect(measurements.flippedDeltaRight).toBe(0);
        expect(measurements.flippedDeltaBottom).toBe(0);
    });

    async function flushSettings(page) {
        await page.evaluate(async () => (await import('/script.js')).saveSettings());
    }

    async function readDebuggerResults(popup) {
        return popup.evaluate(node => ({
            steps: node.querySelector('#regex_debugger_steps_output').innerHTML,
            final: node.querySelector('#regex_debugger_final_output').innerHTML,
            rules: [...node.querySelectorAll('.regex-debugger-rule')].map(rule => ({
                id: rule.dataset.id,
                name: rule.querySelector('.rule-name').textContent,
                regex: rule.querySelector('.rule-regex').textContent,
                enabled: rule.querySelector('.rule-enabled').checked,
            })),
        }));
    }

    async function dismissPopup(page, popup, exit) {
        if (exit === 'escape') {
            await page.keyboard.press('Escape');
            return;
        }
        if (exit === 'back') {
            await popup.getByRole('button', { name: 'Back', exact: true }).click();
            return;
        }
        await popup.locator(exit === 'save' ? '.popup-button-ok' : '.popup-button-cancel').click();
    }

    async function navigateExpandedResult(page, parent, viewport, view, exit, results) {
        await parent.locator(`#regex_debugger_expand_${view}`).click();
        const expanded = await currentPopup(page, view === 'steps' ? '.expanded-regex-container' : '.regex-popup-content');
        await expectPushedPage(expanded, parent);
        await expectDebuggerScrollers(expanded, { expanded: true });
        expect(await expanded.locator(view === 'steps' ? '.expanded-regex-content' : '.regex-popup-content').innerHTML()).toBe(results[view]);
        if (view === 'steps') {
            const lastLink = expanded.locator('.expanded-regex-nav a').last();
            await lastLink.click();
            await expect(lastLink).toHaveClass(/active/);
            await expect(expanded.locator('.expanded-regex-content .step-result')).toHaveCount(12);
            await expect.poll(() => expanded.locator('.popup-content').evaluate(node => node.scrollTop)).toBeGreaterThan(0);
            await expectInsideBody(expanded.locator('.expanded-regex-content .step-result').last().locator('.step-header'), expanded);
        }
        await captureWindowSurface(page, viewport, `regex-expanded-${view}`);
        await dismissPopup(page, expanded, exit);
        await expectParentRestored(page, expanded, parent);
        expect(await readDebuggerResults(parent)).toEqual(results);
    }

    async function addSecretAndDismiss(page, manager, viewport, state, exit) {
        const parent = await manager.elementHandle();
        await manager.locator('.sb-dialog__header [data-action="add-secret"]').click();
        const addPage = await currentPopup(page, '#newSecretLabel');
        await expect(addPage).toHaveClass(/sb-dialog--dialog/);
        await expect(addPage).not.toHaveClass(/sb-dialog--alert/);
        await expectPushedPage(addPage, manager);
        await expect(page.locator('dialog.popup[open]')).toHaveCount(2);
        // A floating Dialog page follows its content; only a Window page, or a page over a sheet, keeps the height of what it covers.
        const [addHeight, managerHeight] = await Promise.all([addPage, manager].map(node => node.evaluate(element => element.offsetHeight)));
        expect(Math.abs(addHeight - managerHeight) <= 1).toBe(viewport.presentation === 'sheet');
        await expect(addPage.locator('.ds-row-entry--floating')).toHaveCount(2);
        await expect(addPage.locator('.popup-button-ok')).toHaveText('Add');
        await addPage.locator('textarea.popup-input').fill(SECRET_SENTINEL);
        await addPage.locator('#newSecretLabel').fill('  Added fixture  ');
        await expectNoSecretLeaks(page, state);
        await captureWindowSurface(page, viewport, 'api-keys-add-page');
        await dismissPopup(page, addPage, exit);
        await expectParentRestored(page, addPage, manager);
        expect(await manager.evaluate((node, original) => node === original, parent)).toBe(true);
        await parent.dispose();
        await expectNoSecretLeaks(page, state);
        if (exit !== 'save') expect(state.secrets.filter(request => request.endpoint === 'write')).toEqual([]);
    }

    async function openSecretRowMenu(page, row) {
        await row.scrollIntoViewIfNeeded();
        await row.locator('.sb-secret-row__menu').click();
        const menu = page.locator('#sb-action-menu');
        await menu.waitFor({ state: 'visible' });
        return menu;
    }

    async function renameSecretAndDismiss(page, manager, viewport, state, exit) {
        const row = manager.locator('.secretKeyManagerItem[data-sb-list-key="secret:window-secret-23"]');
        const menu = await openSecretRowMenu(page, row);
        await menu.locator('[role="menuitem"][data-action="rename-secret"]').click();
        const alert = await currentPopup(page, 'textarea.popup-input');
        await expect(alert).toHaveClass(/sb-dialog--alert/);
        await expect(alert).not.toHaveClass(/sb-dialog--page/);
        await expect(alert.locator('.ds-row-entry--floating textarea.popup-input')).toHaveCount(1);
        await expect(alert.locator('.popup-button-ok')).toHaveText('Rename');
        await alert.locator('.popup-input').fill('Renamed fixture');
        await captureWindowSurface(page, viewport, 'api-keys-rename-alert');
        await dismissPopup(page, alert, exit);
        await expectParentRestored(page, alert, manager);
        if (exit !== 'save') expect(state.secrets.filter(request => request.endpoint === 'rename')).toEqual([]);
    }

    async function openScraperNotepad(page, manager) {
        await manager.locator('.globalAttachmentsTitle .openActionModalButton').click();
        await manager.locator('.actionButtonsModal .actionButton').filter({ hasText: 'Notepad' }).click();
        return currentPopup(page, '[name="notepadFileContent"]');
    }

    for (const viewport of WINDOW_VIEWPORTS) {
        const size = `${viewport.width}×${viewport.height}`;

        test(`Data Bank Window opens only after its row stylesheet applies, so its rows are styled in the first frame at ${size}`, async ({ page }) => {
            await bootWindowDialogs(page, viewport);
            let release = () => {};
            const held = new Promise((resolve) => { release = resolve; });
            let seen = () => {};
            const requested = new Promise((resolve) => { seen = resolve; });
            await page.route('**/css/sillybunny-entity-list.css*', async (route) => {
                seen();
                await held;
                await route.fallback();
            });
            // The sheet is the manager's own request: nothing that starts the app has loaded it.
            await expect(page.locator('#deferred-entity-list-css')).toHaveCount(0);
            // The first frame in which a dialog is open, and what its rows look like then.
            await page.evaluate(() => {
                window.__dataBankFirstDialog = null;
                new MutationObserver(() => {
                    const dialog = document.querySelector('dialog.popup[open]');
                    if (!dialog || window.__dataBankFirstDialog) return;
                    const link = document.getElementById('deferred-entity-list-css');
                    const row = dialog.querySelector('.attachmentListItem');
                    window.__dataBankFirstDialog = { sheetApplied: Boolean(link?.sheet), rowDisplay: row && getComputedStyle(row).display, rowClass: row?.className };
                }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
            });
            const verified = page.waitForResponse('**/api/files/verify');

            await page.locator('#manageAttachments').dispatchEvent('click');
            await requested;
            await verified;
            // The attachments are verified and drawn while the sheet is held, and the Window would open in the next turns of the page.
            await page.evaluate(() => new Promise((resolve) => {
                let frames = 0;
                const tick = () => (++frames >= 20 ? resolve() : requestAnimationFrame(tick));
                tick();
            }));
            await expect(page.locator('dialog.popup[open]'), 'no Window opens while its row sheet is held').toHaveCount(0);

            release();
            const manager = await currentPopup(page, '.dataBankAttachments');
            await expect(manager.locator('.attachmentListItem').first()).toBeVisible();
            const first = await page.evaluate(() => window.__dataBankFirstDialog);
            expect(first, 'the Window was open in its first frame with the sheet applied').toMatchObject({ sheetApplied: true });
            expect(first.rowClass).toContain('ds-entity-row');
        });

        test(`the Data Bank Add menu opens from the keyboard, its arrow keys move between its rows, and Escape returns the focus to Add at ${size}`, async ({ page }) => {
            await bootWindowDialogs(page, viewport);
            const manager = await openDataBank(page);
            const add = manager.locator('.globalAttachmentsTitle .openActionModalButton');
            await add.focus();
            await page.keyboard.press('Enter');
            await expect(manager.locator('.actionButtonsModal')).toBeVisible();
            await expectArrowKeysMoveBetweenRows(page, { node: '.actionButtonsModal', rows: '.actionButton' });
            await page.keyboard.press('Escape');
            await expect(manager.locator('.actionButtonsModal')).toBeHidden();
            await expect(add).toBeFocused();
        });

        test(`the Data Bank Bulk Edit button takes Enter and Space from the keyboard at ${size}`, async ({ page }) => {
            await bootWindowDialogs(page, viewport);
            const manager = await openDataBank(page);
            const bulk = manager.locator('.attachmentsBulkEditButton');
            await expect(bulk).toHaveAttribute('role', 'button');
            await bulk.focus();
            await expect(bulk).toBeFocused();
            for (const key of ['Space', 'Enter']) {
                await page.keyboard.press(key);
                await expect(manager).toHaveAttribute('data-selection-mode', 'true');
                await expect(bulk).toHaveAttribute('aria-pressed', 'true');
                // The mode moves the focus to its Cancel button, and one press must not also click that button.
                await expect(manager.locator('.sb-dialog__selection-cancel')).toBeFocused();
                await page.keyboard.press('Escape');
                await expect(manager).toHaveAttribute('data-selection-mode', 'false');
                await expect(bulk).toHaveAttribute('aria-pressed', 'false');
                await expect(bulk).toBeFocused();
            }
        });

        test(`the Data Bank Bulk Edit button gets the focus back from Escape while a stylesheet is still loading at ${size}`, async ({ page }) => {
            await bootWindowDialogs(page, viewport);
            const manager = await openDataBank(page);
            const bulk = manager.locator('.attachmentsBulkEditButton');
            let release = () => {};
            const held = new Promise((resolve) => { release = resolve; });
            await page.route('**/css/held-by-the-test.css*', async (route) => {
                await held;
                await route.fulfill({ contentType: 'text/css', body: '' });
            });
            // WebKit answers a style read from the style of the last frame while a stylesheet of the head is pending.
            await page.evaluate(() => {
                const link = document.createElement('link');
                link.rel = 'stylesheet';
                link.href = '/css/held-by-the-test.css';
                document.head.append(link);
            });
            try {
                await bulk.focus();
                await page.keyboard.press('Space');
                await expect(manager).toHaveAttribute('data-selection-mode', 'true');
                await page.keyboard.press('Escape');
                await expect(manager).toHaveAttribute('data-selection-mode', 'false');
                await expect(bulk).toBeFocused();
            } finally {
                release();
            }
        });

        test(`the secondary click, the Menu key and Shift+F10 on an attachment open its menu, whose Select item starts selection with that attachment at ${size}`, async ({ page }) => {
            await bootWindowDialogs(page, viewport);
            const manager = await openDataBank(page);
            await expectRowMenuStartsSelection(page, { row: manager.locator('.attachmentListItem').first(), root: manager });
            await expect(manager.locator('.sb-dialog__selection-title')).toHaveText('1 selected');
        });

        test(`Data Bank Window reaches last actions, toggles :has() bulk mode and accepts a .popup file drop at ${size}`, async ({ page, browserName }) => {
            const state = await bootWindowDialogs(page, viewport);
            const manager = await openDataBank(page);
            await expectWindow(manager, viewport);
            await captureWindowSurface(page, viewport, 'data-bank-main');
            const bulkBox = await manager.locator('.attachmentsBulkEditButton').boundingBox();
            const closeBox = await manager.locator('.popup-button-close').boundingBox();
            expect(bulkBox).not.toBeNull();
            expect(closeBox).not.toBeNull();
            expect(bulkBox.x + bulkBox.width <= closeBox.x || closeBox.x + closeBox.width <= bulkBox.x
            || bulkBox.y + bulkBox.height <= closeBox.y || closeBox.y + closeBox.height <= bulkBox.y).toBe(true);
            const endControlRights = await manager.locator('.sb-dialog__header-end > *').evaluateAll(nodes => nodes
                .filter(node => node.getClientRects().length > 0)
                .map(node => ({ className: node.className, right: node.getBoundingClientRect().right })));
            const closeRight = endControlRights.find(control => control.className.includes('popup-button-close'))?.right;
            expect(closeRight).toBe(Math.max(...endControlRights.map(control => control.right)));
            await expect(manager.locator('.attachmentsBulkEditButton')).toHaveClass(/sb-header-icon-button/);
            await expect(manager.locator('.attachmentsBulkEditButton')).toHaveAttribute('aria-label', 'Bulk Edit');
            await expect(manager.locator('.attachmentsBulkEditButton i')).toHaveClass(/fa-check-square/);
            const headingStyles = await manager.locator('.globalAttachmentsTitle').evaluate(node => {
                const probeSurface = document.createElement('dialog');
                probeSurface.className = 'popup sb-dialog sb-dialog--window';
                const probeContent = document.createElement('div');
                probeContent.className = 'popup-content';
                const probeHeading = document.createElement('h3');
                probeHeading.className = 'ds-pref-group-heading';
                probeContent.append(probeHeading);
                probeSurface.append(probeContent);
                document.body.append(probeSurface);
                const actual = getComputedStyle(node);
                const reference = getComputedStyle(probeHeading);
                const result = {
                    actual: { fontSize: actual.fontSize, fontWeight: actual.fontWeight, letterSpacing: actual.letterSpacing },
                    reference: { fontSize: reference.fontSize, fontWeight: reference.fontWeight, letterSpacing: reference.letterSpacing },
                };
                probeSurface.remove();
                return result;
            });
            expect(headingStyles.actual).toEqual(headingStyles.reference);
            await expect(manager.locator('.sb-data-bank-search-toggle')).toHaveAttribute('aria-expanded', 'false');
            await expect(manager.locator('.sb-data-bank-search-toggle')).not.toHaveAttribute('aria-pressed', 'true');
            const rows = manager.locator('.globalAttachmentsList .attachmentListItem');
            await expect(rows).toHaveCount(ATTACHMENT_COUNT);
            await expect(manager.locator('.characterAttachmentsList .attachmentEmptyRow')).toHaveText('No data');
            await expect(manager.locator('.chatAttachmentsList .attachmentEmptyRow')).toHaveText('No data');
            await expect(manager.locator('.sb-data-bank-search-toggle')).toBeVisible();
            // A status page that carries `hidden` stays out of the layout; its own display rule must not win over the attribute.
            await expect(manager.locator('.data-bank-empty-search')).toHaveCSS('display', 'none');
            await manager.locator('.sb-data-bank-search-toggle').click();
            await expect(manager.locator('#attachmentSearch')).toBeVisible();
            await expectSharedDialogEntryStyles(manager.locator('#attachmentSearch'));
            await expect(manager.locator('.sb-data-bank-search-toggle')).toHaveAttribute('aria-expanded', 'true');
            await manager.locator('#attachmentSearch').fill('attachment 28');
            await expect(rows).toHaveCount(1);
            await manager.locator('#attachmentSearch').fill('');
            await expect(rows).toHaveCount(ATTACHMENT_COUNT);
            await manager.locator('#attachmentSearch').fill('no-matching-attachment');
            await expect(rows).toHaveCount(0);
            await expect(manager.locator('.data-bank-search-status')).toHaveText('No results');
            await expect(manager.locator('.data-bank-empty-search')).toBeVisible();
            await manager.locator('#attachmentSearch').fill('');
            await expect(rows).toHaveCount(ATTACHMENT_COUNT);
            await expect(manager.locator('.data-bank-empty-search')).toHaveCSS('display', 'none');
            await manager.locator('.sb-data-bank-search-toggle').click();
            await expect(manager.locator('#attachmentSearch')).toBeHidden();
            await expect(manager.locator('.sb-data-bank-search-toggle')).toHaveAttribute('aria-expanded', 'false');
            await manager.locator('.sb-data-bank-sort').click();
            await manager.getByRole('menuitemradio', { name: 'Name (Z-A)' }).click();
            await expect(rows.first().locator('.attachmentListItemName')).toHaveText('Window attachment 28.txt');
            const sortState = await page.evaluate(async () => {
                const { accountStorage } = await import('/scripts/util/AccountStorage.js');
                return [accountStorage.getItem('DataBank_sortField'), accountStorage.getItem('DataBank_sortOrder')];
            });
            expect(sortState).toEqual(['name', 'desc']);
            await manager.locator('.sb-data-bank-sort').click();
            await manager.getByRole('menuitemradio', { name: 'Name (A-Z)' }).click();
            for (const [section, source] of [['characterAttachmentsBlock', 'character'], ['chatAttachmentsBlock', 'chat']]) {
                await manager.locator(`.${section} .openActionModalButton`).click();
                await expect(manager.locator('.actionButtonsModal')).toHaveAttribute('data-attachment-manager-target', source);
                /* eslint-disable playwright/no-conditional-in-test, playwright/no-conditional-expect -- a sheet and a popover are different surfaces */
                if (viewport.presentation === 'sheet') {
                    await expect(manager.locator('.actionButtonsModal')).toHaveAttribute('data-sb-menu-sheet', '');
                    await expect(manager.locator('.actionButtonsModal > .sb-dialog__handle')).toBeVisible();
                    expect(await manager.locator('.actionButtonsModal .actionButton').first().evaluate(row => row.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
                }
                /* eslint-enable playwright/no-conditional-in-test, playwright/no-conditional-expect */
                // On a phone the menu is a bottom sheet with a scrim over the heading, so the press that dismisses it lands on the scrim.
                // eslint-disable-next-line playwright/no-conditional-in-test -- a sheet and a popover are dismissed from different places
                await (viewport.presentation === 'sheet' ? page.locator('.sb-menu-sheet-scrim') : manager.locator('.globalAttachmentsTitle')).click();
                await expect(manager.locator('.actionButtonsModal')).toBeHidden();
            }
            // At every width Escape closes the menu alone and the focus returns to the Add button that opened it.
            await manager.locator('.chatAttachmentsBlock .openActionModalButton').click();
            await expect(manager.locator('.actionButtonsModal')).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(manager.locator('.actionButtonsModal')).toBeHidden();
            await expect(manager.locator('.chatAttachmentsBlock .openActionModalButton')).toBeFocused();
            await expect(manager.locator('.attachmentListItem').first()).toBeVisible();
            const body = manager.locator('.popup-content');
            expect(await body.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
            await rows.last().scrollIntoViewIfNeeded();
            await expect(rows.last().locator('.attachmentListItemName')).toHaveText('Window attachment 28.txt');
            await expect(rows.last().locator('.attachmentListItemMeta')).toContainText('1000 B');
            await expect(rows.last().locator('.viewAttachmentButton')).toBeVisible();
            await expect(rows.last().locator('.attachmentRowMenu')).toBeVisible();
            const rowBounds = await rows.last().boundingBox();
            const menuBounds = await rows.last().locator('.attachmentRowMenu').boundingBox();
            expect(menuBounds.x).toBeGreaterThan(rowBounds.x + rowBounds.width / 2);
            await expect(rows.last().locator('.right_menu_button')).toHaveCount(7);
            await expect(rows.last().locator('.disableAttachmentButton')).toBeHidden();
            expect(await body.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
            await captureWindowSurface(page, viewport, 'data-bank-last-row');

            const deletesBeforeConfirm = state.deletes.length;
            await rows.first().locator('.attachmentRowMenu').click();
            await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
            const deleteAlert = page.getByRole('alertdialog');
            await expect(deleteAlert).toBeVisible();
            await expect(deleteAlert.locator('.popup-button-cancel')).toBeFocused();
            await page.keyboard.press('Enter');
            expect(state.deletes).toHaveLength(deletesBeforeConfirm);
            await expect(deleteAlert).toHaveCount(0);

            await rows.first().locator('.attachmentRowMenu').click();
            await page.getByRole('menuitem', { name: 'Disable', exact: true }).click();
            await expect(rows.first()).toHaveClass(/disabled/);
            await rows.first().locator('.attachmentRowMenu').click();
            await page.getByRole('menuitem', { name: 'Enable', exact: true }).click();
            await expect(rows.first()).not.toHaveClass(/disabled/);

            await rows.first().locator('.attachmentRowMenu').click();
            await page.getByRole('menuitem', { name: 'Move', exact: true }).click();
            const moveDialog = await currentPopup(page, '.moveAttachmentTarget');
            await expect(moveDialog.locator('.moveAttachmentTarget')).toBeVisible();
            await moveDialog.locator('.popup-button-cancel').click();
            await expect(moveDialog).toHaveCount(0);

            const downloadPromise = page.waitForEvent('download');
            await rows.first().locator('.attachmentRowMenu').click();
            await page.getByRole('menuitem', { name: 'Download', exact: true }).click();
            expect(suggestedName(await downloadPromise, browserName)).toBe('Window attachment 01.txt');

            await manager.locator('.attachmentsBulkEditButton').click();
            const selectionBar = manager.locator('.sb-data-bank-selection-bar');
            const selectionAction = name => selectionBar.getByRole('button', { name, exact: true });
            await expect(manager.locator('.attachmentsBulkEditCheckbox')).toBeChecked();
            await expect(manager.locator('.attachmentsBulkEditButton')).toHaveAttribute('aria-pressed', 'true');
            await expect(manager).toHaveAttribute('data-selection-mode', 'true');
            await expect(selectionBar).toBeVisible();
            await expect(selectionBar).toHaveCSS('display', 'flex');
            await expect(selectionBar.getByRole('button')).toHaveText(['Disable', 'Enable', 'Delete']);
            await expect(manager.locator('.attachmentBulkActionsContainer')).toBeHidden();
            await captureWindowSurface(page, viewport, 'data-bank-bulk');
            const actionBarBounds = await selectionBar.boundingBox();
            const bodyBounds = await body.boundingBox();
            expect(actionBarBounds.y).toBeGreaterThanOrEqual(bodyBounds.y + bodyBounds.height - 1);
            expect(actionBarBounds.x + actionBarBounds.width).toBeLessThanOrEqual((await manager.boundingBox()).x + (await manager.boundingBox()).width + 1);
            await expect(rows.first().locator('.sb-selection-check')).toBeVisible();
            await expect(selectionAction('Delete')).toBeDisabled();
            await manager.locator('.sb-dialog__selection-cancel').click();
            await expect(manager.locator('.attachmentsBulkEditCheckbox')).not.toBeChecked();
            await expect(manager.locator('.attachmentsBulkEditButton')).toHaveAttribute('aria-pressed', 'false');
            await expect(manager).toHaveAttribute('data-selection-mode', 'false');
            await expect(selectionBar).toBeHidden();
            await expect(manager.locator('.sb-selection-check')).toHaveCount(0);
            if (viewport.width <= 450) {
                const add = manager.locator('.globalAttachmentsTitle .openActionModalButton');
                await expect(add).toHaveCSS('width', '44px');
                await expect(add.locator('span')).toBeHidden();
            }
            await manager.locator('.attachmentsBulkEditButton').click();
            await rows.first().click();
            await expect(rows.first().locator('.attachmentListItemCheckbox')).toBeChecked();
            await selectionAction('Disable').click();
            await expect(rows.first()).toHaveClass(/disabled/);
            await expect(manager.locator('.attachmentsBulkEditCheckbox')).not.toBeChecked();
            await expect(selectionBar).toBeHidden();

            await manager.locator('.attachmentsBulkEditButton').click();
            await manager.locator('.sb-dialog__selection-select-all').click();
            await expect(manager.locator('.attachmentListItemCheckbox:checked')).toHaveCount(ATTACHMENT_COUNT);
            await manager.locator('.sb-dialog__selection-select-all').click();
            await expect(manager.locator('.attachmentListItemCheckbox:checked')).toHaveCount(0);
            await rows.first().click();
            await selectionAction('Enable').click();
            await expect(rows.first()).not.toHaveClass(/disabled/);

            const deletesBeforeBulkConfirm = state.deletes.length;
            await manager.locator('.attachmentsBulkEditButton').click();
            await rows.first().click();
            await selectionAction('Delete').click();
            const bulkDeleteAlert = await currentPopup(page, '.popup-content');
            await expect(bulkDeleteAlert).toHaveAttribute('role', 'alertdialog');
            await expect(bulkDeleteAlert.locator('.popup-button-cancel')).toBeFocused();
            await page.keyboard.press('Enter');
            await expect(bulkDeleteAlert).toHaveCount(0);
            expect(state.deletes).toHaveLength(deletesBeforeBulkConfirm);

            const transfer = await page.evaluateHandle(() => {
                const data = new DataTransfer();
                data.items.add(new File(['dropped window fixture'], 'dropped-window.txt', { type: 'text/plain' }));
                return data;
            });
            await manager.dispatchEvent('dragover', { dataTransfer: transfer });
            await expect(manager).toHaveClass(/drop_target.*dragover/);
            await manager.dispatchEvent('drop', { dataTransfer: transfer });
            await transfer.dispose();
            const choice = await currentPopup(page, '.droppedFilesTarget');
            await expectPushedPage(choice, manager);
            await choice.locator('.popup-button-ok').click();
            await expectParentRestored(page, choice, manager);
            await expect.poll(() => state.uploads.length).toBe(1);
            expect(Buffer.from(state.uploads[0].data, 'base64').toString()).toBe('dropped window fixture');
            await expect(rows).toHaveCount(ATTACHMENT_COUNT + 1);
            await flushSettings(page);
            expect(state.settings.at(-1).extension_settings.attachments).toContainEqual(expect.objectContaining({ name: 'dropped-window.txt', url: state.uploads[0].path }));
            expect(state.deletes).toEqual([]);
        });

        test(`Data Bank viewer Back/Escape and notepad Cancel/Escape preserve the parent; Save persists at ${size}`, async ({ page }) => {
            const state = await bootWindowDialogs(page, viewport);
            const manager = await openDataBank(page);
            const row = manager.locator('.globalAttachmentsList [data-attachment-url="/fixtures/window-0.txt"]');
            const baseline = await readExtensions(page);
            for (const exit of ['back', 'escape']) {
                await row.locator('.viewAttachmentButton').click();
                const viewer = await currentPopup(page, '.file_modal');
                await expect(viewer).toHaveClass(/sb-dialog--window/);
                await expectPushedPage(viewer, manager);
                await expect(viewer.locator('code.txt')).toHaveText(ATTACHMENT_TEXT);
                await expect(viewer.getByRole('button', { name: 'Back', exact: true })).toBeInViewport();
                await captureWindowSurface(page, viewport, 'data-bank-viewer');
                await dismissPopup(page, viewer, exit);
                await expectParentRestored(page, viewer, manager);
            }
            for (const exit of ['cancel', 'escape']) {
                await row.locator('.attachmentRowMenu').click();
                await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
                const editor = await currentPopup(page, '[name="notepadFileContent"]');
                await expectPushedPage(editor, manager);
                await expect(editor.locator('[name="notepadFileContent"]')).toHaveValue(ATTACHMENT_TEXT);
                await editor.locator('[name="notepadFileName"]').fill('discarded.txt');
                await editor.locator('[name="notepadFileContent"]').fill('discarded attachment edits');
                await dismissPopup(page, editor, exit);
                await expectParentRestored(page, editor, manager);
                expect(await readExtensions(page)).toEqual(baseline);
                expect(state.uploads).toEqual([]);
                expect(state.deletes).toEqual([]);
            }
            await row.locator('.attachmentRowMenu').click();
            await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
            const editor = await currentPopup(page, '[name="notepadFileContent"]');
            await expectPushedPage(editor, manager);
            await editor.locator('[name="notepadFileName"]').fill('saved-window-attachment.txt');
            await editor.locator('[name="notepadFileContent"]').fill('Saved attachment: exact whitespace\n  second line\n');
            await captureWindowSurface(page, viewport, 'data-bank-notepad');
            await editor.locator('.popup-button-ok').click();
            await expectParentRestored(page, editor, manager);
            await expect.poll(() => state.uploads.length).toBe(1);
            expect(Buffer.from(state.uploads[0].data, 'base64').toString()).toBe('Saved attachment: exact whitespace\n  second line\n');
            expect(state.deletes).toEqual([{ path: '/fixtures/window-0.txt' }]);
            await expect(manager.locator('.globalAttachmentsList')).toContainText('saved-window-attachment.txt');
            await flushSettings(page);
            const saved = state.settings.at(-1).extension_settings.attachments;
            expect(saved).toHaveLength(ATTACHMENT_COUNT);
            expect(saved.some(item => item.url === '/fixtures/window-0.txt')).toBe(false);
            expect(saved).toContainEqual(expect.objectContaining({ name: 'saved-window-attachment.txt', url: state.uploads[0].path }));

            await manager.locator('.globalAttachmentsList [data-attachment-url="/fixtures/window-1.txt"] .viewAttachmentButton').click();
            const chainViewer = await currentPopup(page, '.file_modal');
            await expectPushedPage(chainViewer, manager);
            await expect(chainViewer.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
            await chainViewer.getByRole('button', { name: 'Close', exact: true }).click();
            await expect(page.locator('dialog.popup')).toHaveCount(0);
            expect(state.uploads).toHaveLength(1);
            expect(state.deletes).toEqual([{ path: '/fixtures/window-0.txt' }]);
        });

        test(`scrapers.js Notepad pushes a page and returns a File only on Save at ${size}`, async ({ page }) => {
            const state = await bootWindowDialogs(page, viewport);
            const manager = await openDataBank(page);
            // Observe the real return boundary without substituting the scraper or its Popup.
            await page.evaluate(async () => {
                const { ScraperManager } = await import('/scripts/scrapers.js');
                const runScraper = ScraperManager.runDataBankScraper.bind(ScraperManager);
                window.__windowScraperResults = [];
                ScraperManager.runDataBankScraper = async id => {
                    const files = await runScraper(id);
                    window.__windowScraperResults.push(files ? await Promise.all(files.map(async file => ({
                        isFile: file instanceof File, name: file.name, type: file.type, text: await file.text(),
                    }))) : null);
                    return files;
                };
            });
            for (const exit of ['cancel', 'escape']) {
                const notepad = await openScraperNotepad(page, manager);
                await expectPushedPage(notepad, manager);
                await notepad.locator('[name="notepadFileContent"]').fill('unsaved scraper note');
                await dismissPopup(page, notepad, exit);
                await expectParentRestored(page, notepad, manager);
            }
            const notepad = await openScraperNotepad(page, manager);
            await expectPushedPage(notepad, manager);
            await notepad.locator('[name="notepadFileName"]').fill('  scraper-window-note  ');
            await notepad.locator('[name="notepadFileContent"]').fill('scraper file result\n');
            await captureWindowSurface(page, viewport, 'scraper-notepad');
            await notepad.locator('.popup-button-ok').click();
            await expectParentRestored(page, notepad, manager);
            await expect.poll(() => page.evaluate(() => window.__windowScraperResults)).toEqual([
                null, null, [{ isFile: true, name: 'Notepad - scraper-window-note.txt', type: 'text/plain', text: 'scraper file result\n' }],
            ]);
            await expect.poll(() => state.uploads.length).toBe(1);
            expect(Buffer.from(state.uploads[0].data, 'base64').toString()).toBe('scraper file result\n');
            await expect(manager.locator('.globalAttachmentsList')).toContainText('Notepad - scraper-window-note.txt');
        });

        test(`a scraper Dialog over Data Bank is a page that follows its content, not the Window it covers at ${size}`, async ({ page }) => {
            await bootWindowDialogs(page, viewport);
            const manager = await openDataBank(page);
            await page.evaluate(async () => {
                const { ScraperManager } = await import('/scripts/scrapers.js');
                void ScraperManager.runDataBankScraper('web');
            });
            const scraper = await currentPopup(page, 'textarea.popup-input');
            await expect(scraper).toHaveClass(/sb-dialog--dialog/);
            await expectPushedPage(scraper, manager);
            const [scraperHeight, managerHeight] = await Promise.all([scraper, manager].map(node => node.evaluate(element => element.offsetHeight)));
            expect(Math.abs(scraperHeight - managerHeight) <= 1).toBe(viewport.presentation === 'sheet');
            await captureWindowSurface(page, viewport, 'scraper-web-page');
            await dismissPopup(page, scraper, 'cancel');
            await expectParentRestored(page, scraper, manager);
        });

        test(`Regex editor Window reaches trailing switches and saves exact script values, not Cancel at ${size}`, async ({ page }) => {
            const state = await bootWindowDialogs(page, viewport);
            const editor = await openRegex(page, 'editor');
            await expectWindow(editor, viewport);
            await editor.locator('.popup-content').evaluate(node => { node.scrollTop = node.scrollHeight; });
            await expectInsideBody(editor.locator('input[name="only_format_prompt"]'), editor);
            await expect(editor.locator('input[type="checkbox"]')).toHaveCount(9);
            for (const name of ['disabled', 'run_on_edit', 'only_format_display', 'only_format_prompt']) {
                await expect(editor.locator(`input[name="${name}"]`)).toBeEnabled();
                await expectInsideBody(editor.locator(`input[name="${name}"]`), editor);
            }
            await editor.locator('.regex_script_name').fill('Window saved regex');
            await editor.locator('.find_regex').fill('/saved/g');
            await editor.locator('.regex_replace_string').fill('persisted $1\n');
            await editor.locator('.regex_trim_strings').fill('trim-one\ntrim-two');
            await editor.locator('input[name="replace_position"][value="1"]').uncheck();
            await editor.locator('input[name="replace_position"][value="2"]').check();
            await editor.locator('input[name="replace_position"][value="6"]').check();
            await editor.locator('input[name="disabled"]').check();
            await editor.locator('input[name="run_on_edit"]').uncheck();
            await editor.locator('input[name="only_format_display"]').uncheck();
            await editor.locator('input[name="only_format_prompt"]').check();
            await editor.locator('select[name="substitute_regex"]').selectOption('2');
            await editor.locator('input[name="min_depth"]').fill('1');
            await editor.locator('input[name="max_depth"]').fill('9');
            await editor.locator('.popup-content').evaluate(node => { node.scrollTop = node.scrollHeight; });
            await captureWindowSurface(page, viewport, 'regex-editor-last-controls');
            await editor.locator('.popup-button-ok').click();
            await expect(editor).toHaveCount(0);
            const expected = {
                scriptName: 'Window saved regex', findRegex: '/saved/g', replaceString: 'persisted $1\n',
                trimStrings: ['trim-one', 'trim-two'], placement: [2, 6], disabled: true,
                markdownOnly: false, promptOnly: true, runOnEdit: false, substituteRegex: 2, minDepth: 1, maxDepth: 9,
            };
            await expect.poll(async () => (await readExtensions(page)).regex.at(-1)).toMatchObject(expected);
            await expect.poll(() => state.settings.some(settings => settings.extension_settings.regex.some(script => script.scriptName === expected.scriptName)), { timeout: 15000 }).toBe(true);
            expect(state.settings.at(-1).extension_settings.regex.at(-1)).toMatchObject(expected);
            const baseline = await readExtensions(page);
            const cancelled = await openRegex(page, 'editor');
            await cancelled.locator('.regex_script_name').fill('Window cancelled regex');
            await cancelled.locator('.find_regex').fill('/discarded/g');
            await cancelled.locator('.popup-button-cancel').click();
            await expect(cancelled).toHaveCount(0);
            expect(await readExtensions(page)).toEqual(baseline);
            await flushSettings(page);
            expect(state.settings.at(-1).extension_settings.regex).toEqual(baseline.regex);

            const savedId = baseline.regex.at(-1).id;
            await page.locator(`#saved_regex_scripts [id="${savedId}"] .edit_existing_regex`).dispatchEvent('click');
            const existing = await currentPopup(page, '.regex_editor');
            await expect(existing.locator('.find_regex')).toHaveValue(expected.findRegex);
            await existing.locator('.find_regex').fill('/discarded-existing-edit/g');
            await existing.locator('input[name="disabled"]').uncheck();
            await existing.locator('.popup-button-cancel').click();
            await expect(existing).toHaveCount(0);
            expect(await readExtensions(page)).toEqual(baseline);
            await flushSettings(page);
            expect(state.settings.at(-1).extension_settings.regex).toEqual(baseline.regex);
        });

        test(`Regex debugger has one outer scroller and Steps/Final push/pop without altering results at ${size}`, async ({ page }) => {
            const state = await bootWindowDialogs(page, viewport);
            const debuggerPopup = await openRegex(page, 'debugger');
            await expectWindow(debuggerPopup, viewport);
            await expect(debuggerPopup.locator('.regex-debugger-rules-list')).toBeVisible();
            await expect(debuggerPopup.locator('.regex-debugger-rule')).not.toHaveCount(0);
            await expect(debuggerPopup.locator('.ds-toggle-row')).toBeVisible();
            await expect(debuggerPopup.locator('.ds-select-row')).toBeVisible();
            await expect(debuggerPopup.locator('.regex-debugger-run-button')).toBeVisible();
            await expect(debuggerPopup.locator('.regex-debugger-controls .ds-pref-group')).toHaveCount(1);
            await expect(debuggerPopup.locator('#regex_debugger_run_test')).toHaveCSS('white-space', 'nowrap');
            await expect(debuggerPopup.locator('.regex-debugger-tester .ds-pref-group-heading')).toHaveCount(3);
            const ruleLayout = await debuggerPopup.locator('.regex-debugger-rule').evaluateAll(rules => rules.map(rule => {
                const list = rule.closest('.sortable-list');
                const row = rule.getBoundingClientRect();
                const details = rule.querySelector('.rule-details').getBoundingClientRect();
                const name = rule.querySelector('.rule-name');
                const regex = rule.querySelector('.rule-regex');
                const scope = rule.querySelector('.rule-scope');
                const handle = rule.querySelector('.handle').getBoundingClientRect();
                const edit = rule.querySelector('.edit_rule');
                const editStyle = getComputedStyle(edit);
                const lineHeight = node => parseFloat(getComputedStyle(node).lineHeight) || node.getBoundingClientRect().height;
                return {
                    nameStartsAtDetails: name.getBoundingClientRect().left <= details.left + 1,
                    regexOneLine: regex.getClientRects().length === 1 && regex.getBoundingClientRect().height <= lineHeight(regex) * 1.5,
                    scopeOneLine: scope.getClientRects().length === 1 && scope.getBoundingClientRect().height <= lineHeight(scope) * 1.5,
                    rowFitsList: row.right <= list.getBoundingClientRect().right + 1,
                    handleNearListStart: handle.left - list.getBoundingClientRect().left <= 16,
                    editIsFlat: editStyle.backgroundColor === 'transparent' || editStyle.backgroundColor === 'rgba(0, 0, 0, 0)',
                };
            }));
            expect(ruleLayout.every(layout => Object.values(layout).every(Boolean))).toBe(true);
            const scopeLayout = await debuggerPopup.locator('#regex_debugger_rules').evaluate(container => ({
                headingsOutsideLists: [...container.querySelectorAll(':scope > .regex-debugger-list-header')].every(header => header.parentElement === container),
                scopeListsAreBoxed: [...container.querySelectorAll(':scope > .sortable-list')].every(list => getComputedStyle(list).boxShadow !== 'none' && parseFloat(getComputedStyle(list).borderTopWidth) === 0),
            }));
            expect(scopeLayout).toEqual({ headingsOutsideLists: true, scopeListsAreBoxed: true });
            if (viewport.width <= 450) {
                expect(await debuggerPopup.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
                expect(await debuggerPopup.locator('.regex-debugger-rule').first().evaluate(rule => {
                    const name = rule.querySelector('.rule-name').getBoundingClientRect();
                    const meta = rule.querySelector('.rule-regex').getBoundingClientRect();
                    return name.width > 0 && meta.width > 0 && meta.top >= name.bottom - 1;
                })).toBe(true);
            }
            const input = 'alpha beta\n'.repeat(40);
            const expectedOutput = 'gamma gamma\n'.repeat(40);
            await debuggerPopup.locator('#regex_debugger_raw_input').fill(input);
            await debuggerPopup.locator('#regex_debugger_run_test').click();
            const results = await readDebuggerResults(debuggerPopup);
            await expect(debuggerPopup.locator('#regex_debugger_steps_output .step-result')).toHaveCount(12);
            await expect(debuggerPopup.locator('#regex_debugger_final_output')).toHaveText(expectedOutput);
            await expectDebuggerScrollers(debuggerPopup);
            for (const selector of ['#regex_debugger_steps_output', '#regex_debugger_final_output']) {
                expect(await debuggerPopup.locator(selector).evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
            }
            await debuggerPopup.locator('.popup-content').evaluate(node => { node.scrollTop = 0; });
            await captureWindowSurface(page, viewport, 'regex-debugger');
            for (const view of ['steps', 'final']) {
                for (const exit of ['back', 'escape']) {
                    await navigateExpandedResult(page, debuggerPopup, viewport, view, exit, results);
                }
            }
            await debuggerPopup.locator('.edit_rule').last().click();
            const nestedEditor = await currentPopup(page, '.regex_editor');
            await expectPushedPage(nestedEditor, debuggerPopup);
            await nestedEditor.locator('.popup-button-cancel').click();
            await expectParentRestored(page, nestedEditor, debuggerPopup);
            await expect(debuggerPopup.locator('#regex_debugger_final_output')).toHaveText(expectedOutput);
            await debuggerPopup.locator('#regex_debugger_expand_steps').click();
            const closeChild = await currentPopup(page, '.expanded-regex-container');
            await expectPushedPage(closeChild, debuggerPopup);
            await expect(closeChild.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
            await expect(closeChild.locator('.sb-dialog__close:not(.sb-dialog__back):visible')).toHaveCount(1);
            await expect(closeChild.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
            await closeChild.getByRole('button', { name: 'Back', exact: true }).click();
            await expectParentRestored(page, closeChild, debuggerPopup);
            expect(await readDebuggerResults(debuggerPopup)).toEqual(results);

            await debuggerPopup.locator('#regex_debugger_expand_steps').click();
            const chainChild = await currentPopup(page, '.expanded-regex-container');
            await expectPushedPage(chainChild, debuggerPopup);
            await captureWindowSurface(page, viewport, 'regex-expanded-back-close');
            await chainChild.getByRole('button', { name: 'Close', exact: true }).click();
            await expect(page.locator('dialog.popup')).toHaveCount(0);
            expect(state.pageErrors).toEqual([]);
        });

        test(`API Keys Window reaches row actions and keeps Add/Rename Alerts and secret values isolated at ${size}`, async ({ page, browserName }) => {
            const state = await bootWindowDialogs(page, viewport);
            await trackClipboard(page, browserName);
            const manager = await openApiKeyManager(page);
            await expectWindow(manager, viewport);
            await expect(manager.locator('.sb-dialog__subtitle')).toHaveText('api_key_openai');
            await expect(manager.locator('.secretKeyManagerHeader')).toHaveCount(0);
            await expect(manager.locator('.sb-dialog__header .sb-secrets-search-toggle')).toBeVisible();
            await expect(manager.locator('.sb-dialog__header [data-action="add-secret"]')).toBeVisible();
            const headerParity = await manager.evaluate(dlg => {
                const add = dlg.querySelector('.sb-dialog__header [data-action="add-secret"]');
                const close = dlg.querySelector('.sb-dialog__header .popup-button-close');
                const addRect = add.getBoundingClientRect();
                const closeRect = close.getBoundingClientRect();
                const addStyle = getComputedStyle(add);
                const closeStyle = getComputedStyle(close);
                return {
                    add: { width: Math.round(addRect.width), height: Math.round(addRect.height), borderRadius: addStyle.borderRadius, fontSize: addStyle.fontSize, opacity: addStyle.opacity },
                    close: { width: Math.round(closeRect.width), height: Math.round(closeRect.height), borderRadius: closeStyle.borderRadius, fontSize: closeStyle.fontSize, opacity: closeStyle.opacity },
                    gap: Math.round(closeRect.left - addRect.right),
                };
            });
            expect(headerParity.close).toEqual(headerParity.add);
            expect(headerParity.close).toMatchObject({ width: 40, height: 40, borderRadius: '999px', opacity: '1' });
            expect(headerParity.gap).toBe(6);
            const rows = manager.locator('.secretKeyManagerItem');
            await expect(rows).toHaveCount(SECRET_COUNT);
            await expect(rows.first()).toHaveAttribute('aria-current', 'true');
            await expect(rows.first().locator('.sb-secret-status-chip')).toHaveText('Active');
            await captureWindowSurface(page, viewport, 'api-keys-top');
            await rows.last().scrollIntoViewIfNeeded();
            await expectInsideBody(rows.last().locator('button[data-action="copy-secret"]'), manager);
            await expectInsideBody(rows.last().locator('.sb-secret-row__menu'), manager);
            expect(await rows.last().evaluate(row => {
                const info = row.querySelector('.secretKeyManagerItemInfo').getBoundingClientRect();
                const suffix = row.querySelector('.sb-secret-row__suffix').getBoundingClientRect();
                const visibleButtons = [...row.querySelectorAll('.sb-secret-row__suffix button')].filter(b => b.getClientRects().length > 0);
                return visibleButtons.length === 2 && suffix.left >= info.right - 1;
            })).toBe(true);
            // Header search filters rows live and restores on Escape.
            await manager.locator('.sb-secrets-search-toggle').click();
            await expectSharedDialogEntryStyles(manager.locator('.sb-secrets-search input'));
            await manager.locator('.sb-secrets-search input').fill('Window key 24');
            await expect(manager.locator('.secretKeyManagerItem:not([hidden])')).toHaveCount(1);
            await manager.locator('.sb-secrets-search input').press('Escape');
            await manager.locator('.sb-secrets-search input').press('Escape');
            await expect(manager.locator('.secretKeyManagerItem:not([hidden])')).toHaveCount(SECRET_COUNT);
            await rows.last().scrollIntoViewIfNeeded();
            // Clicking an inactive row rotates/activates it and moves the Active status chip.
            await rows.last().click();
            await expect.poll(() => state.secrets.filter(request => request.endpoint === 'rotate')).toEqual([{ endpoint: 'rotate', key: 'api_key_openai', id: 'window-secret-23' }]);
            await expect(rows.last()).toHaveClass(/active/);
            await expect(rows.last().locator('.sb-secret-status-chip')).toHaveText('Active');
            await captureWindowSurface(page, viewport, 'api-keys-last-row');
            await rows.last().locator('button[data-action="copy-secret"]').click();
            await expect.poll(() => copiedText(page, browserName)).toBe(SECRET_SENTINEL);
            await expectNoSecretLeaks(page, state);

            for (const exit of ['cancel', 'escape', 'save']) {
                await addSecretAndDismiss(page, manager, viewport, state, exit);
            }
            await expect.poll(() => rows.count()).toBe(SECRET_COUNT + 1);
            expect(state.secrets.filter(request => request.endpoint === 'write')).toEqual([{ endpoint: 'write', key: 'api_key_openai', value: SECRET_SENTINEL, label: 'Added fixture', activate: true }]);
            for (const exit of ['cancel', 'escape', 'save']) {
                await renameSecretAndDismiss(page, manager, viewport, state, exit);
            }
            await expect.poll(() => state.secrets.filter(request => request.endpoint === 'rename')).toEqual([{ endpoint: 'rename', key: 'api_key_openai', id: 'window-secret-23', label: 'Renamed fixture' }]);
            await expect(rows.filter({ hasText: 'Renamed fixture' })).toHaveCount(1);
            const targetRow = manager.locator('.secretKeyManagerItem[data-sb-list-key="secret:window-secret-23"]');
            const deleteMenu = await openSecretRowMenu(page, targetRow);
            await captureWindowSurface(page, viewport, 'api-keys-row-menu');
            await deleteMenu.locator('[role="menuitem"][data-action="delete-secret"]').click();
            const confirmation = await currentPopup(page, '.popup-button-cancel');
            await confirmation.locator('.popup-button-cancel').click();
            await expectParentRestored(page, confirmation, manager);
            expect(state.secrets.filter(request => request.endpoint === 'delete')).toEqual([]);
            await expectNoSecretLeaks(page, state);
        });

        test(`API Keys Window: the ID of a key is a button that Tab reaches and Enter and Space press at ${size}`, async ({ page, browserName }) => {
            await bootWindowDialogs(page, viewport);
            await trackClipboard(page, browserName);
            const manager = await openApiKeyManager(page);
            const row = manager.locator('.secretKeyManagerItem[data-sb-list-key="secret:window-secret-23"]');
            await row.scrollIntoViewIfNeeded();
            const copyId = row.locator('.secretKeyManagerItemId');
            await expect(copyId).toHaveAttribute('role', 'button');
            await expect(copyId).toHaveAccessibleName(/Copy ID/);
            await row.focus();
            await page.keyboard.press('Tab');
            await expect(copyId).toBeFocused();
            await page.keyboard.press('Enter');
            await expect.poll(() => copiedText(page, browserName)).toBe('window-secret-23');
            await page.keyboard.press('Space');
            await expect(copyId).toBeFocused();
            await expect(row).not.toHaveClass(/\bactive\b/);
        });
    }
});
