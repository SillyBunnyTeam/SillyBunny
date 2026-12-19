import { expect, test } from '@playwright/test';
import { PHONE, SURFACES } from '../../support/helpers/dialog-accessibility-surfaces.js';
import { inEngines } from '../../support/engines.js';

/*
 * The touch focus policy over every surface of the dialog registry: on a touch device, opening a dialog, window, sheet or
 * panel never moves the focus to a text entry, because that opens the on-screen keyboard and resizes the viewport. The
 * registry is the one that the accessibility spec walks, so a surface that is added to it is checked here without a line
 * of its own.
 *
 * A surface that asks the user for a short text (a name prompt) focuses its field on purpose, by the maintainer's decision;
 * it is listed in `TYPES_ON_OPEN` with its reason, and left out here. No surface of the registry is one today.
 */

test.use({ hasTouch: true, isMobile: true, viewport: PHONE, contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 120_000 });

/** @type {Record<string, string>} Surface id to the reason that opening it puts the focus in a text entry. */
const TYPES_ON_OPEN = {};

const phoneOf = surface => surface.viewports.find(viewport => viewport.width === PHONE.width && viewport.height === PHONE.height);

/**
 * Records every focus that lands on a text entry from now on, and reads the one the document holds now. The opener of a surface
 * is the control that the step of the spec presses to open it, and some openers are text entries (the composer opens a
 * dialog); the step focuses it by hand, so the focus that lands on the opener is not the surface's.
 */
const watchTextFocus = page => page.evaluate(() => {
    const NON_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
    const isText = element => element instanceof HTMLElement && (element.tagName === 'TEXTAREA'
        || (element.tagName === 'INPUT' && !NON_TEXT.has((element.getAttribute('type') || 'text').toLowerCase()))
        || element.isContentEditable);
    const labelOf = element => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${element.className ? `.${String(element.className).trim().split(/\s+/).join('.')}` : ''}`;
    const targets = [];
    document.addEventListener('focusin', (event) => {
        if (isText(event.target)) targets.push(event.target);
    }, true);
    window.sbTextFocus = {
        beyond: opener => targets.filter(target => target !== opener).map(labelOf),
        current: () => (isText(document.activeElement) ? labelOf(document.activeElement) : null),
    };
});

const CHECKED = SURFACES.filter(surface => phoneOf(surface) && !(surface.id in TYPES_ON_OPEN));

inEngines(() => {
    for (const surface of CHECKED) {
    // Firefox has no `isMobile` contexts: Playwright refuses the option there, so the phone state of this file cannot be made.
        test(`${surface.id}: opening it on a touch phone puts no text entry in focus`, { tag: '@no-firefox' }, async ({ page, baseURL }) => {
            const context = await surface.boot(page, baseURL, phoneOf(surface), { motion: false });
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'the page is a touch device').toBe(true);
            await watchTextFocus(page);

            const opener = await surface.open(page, context);
            // A timer of the surface may move the focus a moment after it opens, so the page runs on before the log is read.
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const openerHandle = await opener?.first().elementHandle();
            const { log, current } = await page.evaluate(opened => ({ log: window.sbTextFocus.beyond(opened), current: window.sbTextFocus.current() }), openerHandle);

            expect({ focused: current, focusEvents: log }).toEqual({ focused: null, focusEvents: [] });
        });
    }

    // The file's contexts are `isMobile`, which Firefox refuses, so this test cannot start there either.

    test('the registry has surfaces for a phone, and every excuse names a surface that is in it', { tag: '@no-firefox' }, () => {
        expect(CHECKED.length).toBeGreaterThan(10);
        expect(Object.keys(TYPES_ON_OPEN).filter(id => !SURFACES.some(surface => surface.id === id))).toEqual([]);
    });
});
