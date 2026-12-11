import { expect, test } from '@playwright/test';
import { variantContextOptions } from './helpers/surface-matrix.js';
import { bootSurfaceApp, openSurface } from './helpers/surfaces/boot.js';
import { SURFACES, backendsOf } from './helpers/surfaces/index.js';
import { inEngines } from './support/engines.js';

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
    'dialog.dialog.tts-voices',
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

inEngines(() => {
    test.describe('at 1440x900', () => {
        registerChecks('1440x900');
    });
    // Firefox has no `isMobile` contexts: Playwright refuses the option there, so the phone cannot be made.
    test.describe('at 390x844', { tag: '@no-firefox' }, () => {
        registerChecks('390x844');
    });
});
