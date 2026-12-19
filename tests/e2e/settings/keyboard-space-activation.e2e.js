import { expect, test } from '@playwright/test';
import { variantContextOptions } from '../../support/helpers/surface-matrix.js';
import { bootSurfaceApp, openSurface } from '../../support/helpers/surfaces/boot.js';
import { SURFACES, backendsOf } from '../../support/helpers/surfaces/index.js';
import { bootMiscWithChat } from '../../support/helpers/dialog-accessibility-surfaces.js';
import { inEngines } from '../../support/engines.js';

/*
 * Space activates a control that is only a div with a click handler, as Enter does and as a native button does: once, when the
 * key is released, and without scrolling the page. The controls are ones that a keyboard survey found answering Enter and not Space,
 * on the composer, in windows, on a settings page and in a list; each is a `div` that `keyboard.js` makes a Tab stop.
 * Native controls and text fields keep the browser's own Space.
 */

test.describe.configure({ timeout: 120_000 });

const SAMPLES = [
    { surface: 'settings.customize.interface', name: 'Debug Menu', selector: '#debug_menu' },
    { surface: 'settings.customize.interface', name: 'Clean-Up', selector: '#data_maid_button' },
    { surface: 'dialog.window.sampler-select', name: 'Prioritize', selector: '#prioritizeManuallySelectedSamplers' },
    { surface: 'dialog.window.prompt-itemization', name: 'Show Raw Prompt', selector: '#showRawPrompt' },
    { chat: true, name: 'Chat Actions', selector: '#options_button' },
    { chat: true, name: 'Extensions', selector: '#extensionsMenuButton' },
];

const surfaceById = id => {
    const surface = SURFACES.find(candidate => candidate.id === id);
    if (!surface) throw new Error(`No surface ${id}`);
    return surface;
};

/** Boots the page in the viewport and opens the sample's surface (or the chat page). */
async function openSample(browser, { baseURL, locale, timezoneId }, sample, viewport) {
    const storageState = test.info().project.use.storageState;
    const context = await browser.newContext({ ...variantContextOptions({ viewport }), baseURL, locale, timezoneId, ...(storageState ? { storageState } : {}) });
    const page = await context.newPage();
    if (sample.chat) {
        const [width, height] = viewport.split('x').map(Number);
        await bootMiscWithChat(page, baseURL, { width, height }, { motion: false });
    } else {
        const surface = surfaceById(sample.surface);
        await bootSurfaceApp(page, baseURL, { variant: { viewport }, needs: surface.needs ?? [] });
        await openSurface(page, surface, { viewport, backend: backendsOf(surface)[0] });
    }
    return { context, page };
}

/** Counts the clicks that reach `locator` and the keydown of Space that ends the page's scroll when it is not prevented. */
async function watch(page, locator) {
    await locator.evaluate((element) => {
        window.sbSpaceWatch = { clicks: 0, spacePrevented: null };
        element.addEventListener('click', () => { window.sbSpaceWatch.clicks += 1; });
    });
    await page.evaluate(() => {
        window.addEventListener('keydown', (event) => {
            if (event.key === ' ') window.sbSpaceWatch.spacePrevented = event.defaultPrevented;
        });
    });
}

const readWatch = page => page.evaluate(() => window.sbSpaceWatch);

function registerChecks(viewport) {
    for (const sample of SAMPLES) {
        test(`Space on ${sample.name} clicks it once and does not scroll the page`, async ({ browser, baseURL, locale, timezoneId }) => {
            const { context, page } = await openSample(browser, { baseURL, locale, timezoneId }, sample, viewport);
            try {
                const control = page.locator(sample.selector).first();
                await expect(control).toBeVisible();
                await watch(page, control);
                await control.focus();
                await expect(control, 'the control has the focus').toBeFocused();
                await page.keyboard.press('Space');
                await expect.poll(async () => (await readWatch(page)).clicks, { message: 'clicks after Space' }).toBe(1);
                expect((await readWatch(page)).spacePrevented, 'the keydown of Space is prevented, so the page does not scroll').toBe(true);
            } finally {
                await context.close();
            }
        });
    }

    test('Space in a text field types a space', async ({ browser, baseURL, locale, timezoneId }) => {
        const { context, page } = await openSample(browser, { baseURL, locale, timezoneId }, { chat: true }, viewport);
        try {
            const field = page.locator('#send_textarea');
            await field.fill('a');
            await field.focus();
            await page.keyboard.press('End');
            await page.keyboard.press('Space');
            await page.keyboard.type('b');
            await expect(field).toHaveValue('a b');
        } finally {
            await context.close();
        }
    });

    test('Space on a native button clicks it once', async ({ browser, baseURL, locale, timezoneId }) => {
        const { context, page } = await openSample(browser, { baseURL, locale, timezoneId }, SAMPLES[0], viewport);
        try {
            // A button of the top bar is a real <button>, so the browser clicks it on release and the layer adds nothing.
            const button = page.locator('button.sb-proxy-button', { hasText: 'Home' }).first();
            await expect(button).toBeVisible();
            await watch(page, button);
            await button.focus();
            await page.keyboard.press('Space');
            await expect.poll(async () => (await readWatch(page)).clicks, { message: 'clicks after Space' }).toBe(1);
            await expect.poll(async () => (await readWatch(page)).clicks, { message: 'clicks stay at one' }).toBe(1);
        } finally {
            await context.close();
        }
    });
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
