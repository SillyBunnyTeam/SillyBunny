import { expect, test } from '@playwright/test';
import { variantContextOptions } from '../../support/helpers/surface-matrix.js';
import { bootSurfaceApp, openSurface } from '../../support/helpers/surfaces/boot.js';
import { SURFACES, backendsOf } from '../../support/helpers/surfaces/index.js';
import { inEngines } from '../../support/engines.js';

/*
 * Where the focus is when a modal dialog has opened: inside the dialog, never on the page body. A framed popup hides its own default
 * button (a window shows only its header Close), and the browser cannot focus a hidden control, so these dialogs once opened with the
 * focus on the page behind them and a keyboard user had to Tab through the page to reach them.
 *
 * The dialogs are the ones that a keyboard survey of the surface registry found with the focus on the body: windows, dialogs and an alert,
 * each with a different first control. A phone is a touch device, where a text field must not take the focus either; those dialogs
 * (`dialog-touch-text-focus.e2e.js`) are checked there, and this file asks only that the focus is inside the dialog.
 */

const IDS = [
    'dialog.window.token-counter',
    'dialog.window.admin-panel',
    'dialog.window.extensions-manager',
    'dialog.window.settings-snapshots',
    'dialog.window.tts-voices',
    'dialog.dialog.account-info',
    'dialog.dialog.persona-selection',
    'dialog.alert.delete-media',
];

/** Surfaces that are no native `<dialog>`: the id and the element that the focus must be inside. */
const ROOTED = [
    ['dialog.alert.legacy-dialogue-popup', '#dialogue_popup'],
];

test.describe.configure({ timeout: 120_000 });

const surfaceById = id => {
    const surface = SURFACES.find(candidate => candidate.id === id);
    if (!surface) throw new Error(`No surface ${id}`);
    return surface;
};

function registerChecks(viewport) {
    for (const [id, root] of ROOTED) {
        test(`${id}: opens with the focus inside ${root}`, async ({ browser, baseURL, locale, timezoneId }) => {
            const surface = surfaceById(id);
            const storageState = test.info().project.use.storageState;
            const context = await browser.newContext({ ...variantContextOptions({ viewport }), baseURL, locale, timezoneId, ...(storageState ? { storageState } : {}) });
            try {
                const page = await context.newPage();
                await bootSurfaceApp(page, baseURL, { variant: { viewport }, needs: surface.needs ?? [] });
                await openSurface(page, surface, { viewport, backend: backendsOf(surface)[0] });
                await expect.poll(() => page.evaluate(selector => document.querySelector(selector)?.contains(document.activeElement) ?? false, root), { message: `the focus is inside ${root}` }).toBe(true);
            } finally {
                await context.close();
            }
        });
    }
    for (const id of IDS) {
        test(`${id}: opens with the focus inside the dialog`, async ({ browser, baseURL, locale, timezoneId }) => {
            const surface = surfaceById(id);
            const storageState = test.info().project.use.storageState;
            const context = await browser.newContext({ ...variantContextOptions({ viewport }), baseURL, locale, timezoneId, ...(storageState ? { storageState } : {}) });
            try {
                const page = await context.newPage();
                await bootSurfaceApp(page, baseURL, { variant: { viewport }, needs: surface.needs ?? [] });
                await openSurface(page, surface, { viewport, backend: backendsOf(surface)[0] });
                const where = () => page.evaluate(() => {
                    const dialog = [...document.querySelectorAll('dialog[open]:not([closing])')].at(-1);
                    const active = document.activeElement;
                    return {
                        modal: Boolean(dialog?.matches(':modal')),
                        inside: Boolean(dialog && active && dialog.contains(active)),
                        active: active ? `${active.tagName.toLowerCase()}.${String(active.className).trim().split(/\s+/).join('.')}` : null,
                    };
                });
                await expect.poll(where, { message: 'the focus is inside the open modal dialog' }).toMatchObject({ modal: true, inside: true });
            } finally {
                await context.close();
            }
        });
    }
}

/** Boots the app with a button that has the focus, the way a control that opens a popup does, and gives the popup helpers. */
async function bootLegacyPopupPage({ browser, baseURL, locale, timezoneId }, viewport) {
    const storageState = test.info().project.use.storageState;
    const context = await browser.newContext({ ...variantContextOptions({ viewport }), baseURL, locale, timezoneId, ...(storageState ? { storageState } : {}) });
    const page = await context.newPage();
    await bootSurfaceApp(page, baseURL, { variant: { viewport }, needs: [] });
    await page.evaluate(() => {
        const opener = document.createElement('button');
        opener.id = 'legacy-popup-opener';
        opener.type = 'button';
        opener.textContent = 'Open the popup';
        opener.style.cssText = 'position:fixed;left:8px;top:80px;z-index:99999';
        document.body.append(opener);
        opener.focus();
    });
    return { context, page };
}

function registerLegacyPopupChecks(viewport) {
    test('a legacy popup that deletes opens with Cancel focused, and the focus returns to the opener when it closes', async ({ browser, baseURL, locale, timezoneId }) => {
        const { context, page } = await bootLegacyPopupPage({ browser, baseURL, locale, timezoneId }, viewport);
        try {
            await page.evaluate(() => { void window.SillyTavern.getContext().callPopup('<h3>Delete it?</h3>', 'delete_extension'); });
            await expect(page.locator('#dialogue_popup_cancel')).toBeFocused();
            await page.locator('#dialogue_popup_cancel').press('Enter');
            await expect(page.locator('#dialogue_popup')).toBeHidden();
            await expect(page.locator('#legacy-popup-opener')).toBeFocused();
        } finally {
            await context.close();
        }
    });

    test('a legacy confirm popup opens with OK focused, and the focus returns to the opener after OK', async ({ browser, baseURL, locale, timezoneId }) => {
        const { context, page } = await bootLegacyPopupPage({ browser, baseURL, locale, timezoneId }, viewport);
        try {
            const result = page.evaluate(() => window.SillyTavern.getContext().callPopup('<h3>Go on?</h3>', 'confirm'));
            await expect(page.locator('#dialogue_popup_ok')).toBeFocused();
            await page.keyboard.press('Enter');
            expect(await result).toBe(true);
            await expect(page.locator('#dialogue_popup')).toBeHidden();
            await expect(page.locator('#legacy-popup-opener')).toBeFocused();
        } finally {
            await context.close();
        }
    });
}

inEngines(() => {
    test.describe('the legacy popup, at 1440x900', () => {
        registerLegacyPopupChecks('1440x900');

        test('an input popup opens in its field, Enter confirms it, and the focus returns to the opener', async ({ browser, baseURL, locale, timezoneId }) => {
            const { context, page } = await bootLegacyPopupPage({ browser, baseURL, locale, timezoneId }, '1440x900');
            try {
                const result = page.evaluate(() => window.SillyTavern.getContext().callPopup('<h3>Name it</h3>', 'input', 'start'));
                await expect(page.locator('#dialogue_popup_input')).toBeFocused();
                await page.keyboard.type('-end');
                await page.keyboard.press('Enter');
                expect(await result).toBe('start-end');
                await expect(page.locator('#dialogue_popup')).toBeHidden();
                await expect(page.locator('#legacy-popup-opener')).toBeFocused();
            } finally {
                await context.close();
            }
        });
    });
    test.describe('the legacy popup, at 390x844', { tag: '@no-firefox' }, () => {
        registerLegacyPopupChecks('390x844');
    });
    test.describe('at 1440x900', () => {
        registerChecks('1440x900');
    });
    // Firefox has no `isMobile` contexts: Playwright refuses the option there, so the phone cannot be made.
    test.describe('at 390x844', { tag: '@no-firefox' }, () => {
        registerChecks('390x844');
    });
});
