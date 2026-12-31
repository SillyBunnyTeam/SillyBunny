import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { themeSettings } from '../../support/helpers/theme-stub.js';

// Destructive buttons, the responses of an alert and the rows of a menu, as the engine draws them (docs/DESIGN.md: Buttons, Dialogs,
// Menus and Popovers). The contrast of every bundled theme is in tests/unit/settings/destructive-and-alert-buttons-css.test.js.

const OPEN_POPUP = 'dialog.popup[open]:not([closing])';
/** The three forms of an alert: `openAlert()`, a Popup in the alert tier, and the legacy popup that extensions call. */
const FORMS = {
    openAlert: '.sb-dialog__responses > .sb-dialog__response',
    Popup: `${OPEN_POPUP} > .popup-controls > .menu_button`,
    legacy: '#dialogue_popup_controls > .menu_button',
};

const openForm = (page, form, labels = { cancel: 'Cancel', confirm: 'Delete' }) => page.evaluate(async ({ form, labels }) => {
    if (form === 'openAlert') {
        const { openAlert } = await import('/scripts/sillybunny-editor/dialog.js');
        void openAlert({ heading: 'Delete this item?', body: 'This cannot be undone.', responses: [{ id: 'cancel', label: labels.cancel }, { id: 'delete', label: labels.confirm, appearance: 'destructive' }] });
    } else if (form === 'Popup') {
        const { Popup } = await import('/scripts/popup.js');
        const { confirmVerb } = await import('/scripts/sillybunny-delete-confirm.js');
        void Popup.show.confirm('Delete this item?', 'This cannot be undone.', { ...confirmVerb(labels.confirm, { destructive: true }), cancelButton: labels.cancel });
    } else {
        void window.SillyTavern.getContext().callPopup('<h3>Delete this item?</h3>', 'del_chat');
    }
}, { form, labels });

const readResponses = (page, form) => page.locator(FORMS[form]).filter({ visible: true }).evaluateAll(buttons => buttons.map(button => {
    const style = getComputedStyle(button);
    return {
        label: button.textContent.trim(),
        destructive: button.classList.contains('is-destructive'),
        height: button.offsetHeight,
        width: button.offsetWidth,
        radius: style.borderTopLeftRadius,
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].join(' '),
        clipped: button.scrollWidth > button.clientWidth || button.scrollHeight > button.clientHeight,
        top: button.getBoundingClientRect().top,
    };
}));

/** A CSS value as the engine computes it on an element of the page. */
const computed = (page, property, value) => page.evaluate(({ property, value }) => {
    const probe = document.createElement('span');
    probe.style.setProperty(property, value);
    document.body.append(probe);
    const result = getComputedStyle(probe).getPropertyValue(property);
    probe.remove();
    return result;
}, { property, value });

const boot = (page, settings = []) => bootApp(page, { writes: 'stubbed', settings });

for (const form of Object.keys(FORMS)) {
    test.describe(`alert responses: ${form}`, () => {
        test.describe('with a fine pointer', () => {
            test.use({ viewport: { width: 1440, height: 900 } });

            test('are 44px high with 12px corners, and 38px in compact density', async ({ page }) => {
                await boot(page);
                await openForm(page, form);
                await expect.poll(async () => (await readResponses(page, form)).length).toBe(2);
                for (const response of await readResponses(page, form)) {
                    expect(response).toMatchObject({ height: 44, radius: '12px', padding: '10px 20px 10px 20px', clipped: false });
                    expect(response.width).toBeGreaterThanOrEqual(100);
                }
                await page.evaluate(() => { document.documentElement.dataset.sbCompactMode = 'true'; });
                expect((await readResponses(page, form)).map(({ height }) => height)).toEqual([38, 38]);
            });

            test('the destructive one has the red tint and text, and its focus ring is the red, drawn inside', async ({ page }) => {
                await boot(page);
                await openForm(page, form);
                const destructive = page.locator(`${FORMS[form]}.is-destructive`);
                await expect(destructive).toHaveCSS('background-color', await computed(page, 'background-color', 'var(--sb-destructive-button-bg)'));
                await expect(destructive).toHaveCSS('color', await computed(page, 'color', 'var(--sb-destructive-button-text)'));

                await page.locator(FORMS[form]).filter({ hasNot: page.locator('.is-destructive') }).first().focus();
                for (let step = 0; step < 3 && !await destructive.evaluate(node => node === document.activeElement); step++) await page.keyboard.press('Tab');
                await expect(destructive).toBeFocused();
                await expect(destructive).toHaveCSS('box-shadow', await computed(page, 'box-shadow', 'var(--sb-destructive-button-focus-ring)'));
                await expect(destructive).toHaveCSS('outline-style', 'none');

                await destructive.hover();
                await expect(destructive).toHaveCSS('background-color', await computed(page, 'background-color', 'var(--sb-destructive-button-hover-bg)'));
                await page.mouse.down();
                await expect(destructive).toHaveCSS('background-color', await computed(page, 'background-color', 'var(--sb-destructive-button-active-bg)'));
                await page.mouse.move(2, 2);
                await page.mouse.up();
            });
        });

        test.describe('in a short view', () => {
            test.use({ viewport: { width: 800, height: 340 } });

            test('pad 8px 16px and have no minimum width', async ({ page }) => {
                await boot(page);
                await openForm(page, form);
                await expect.poll(async () => (await readResponses(page, form)).length).toBe(2);
                for (const response of await readResponses(page, form)) {
                    expect(response).toMatchObject({ height: 40, radius: '12px', padding: '8px 16px 8px 16px', clipped: false });
                }
                await expect(page.locator(FORMS[form]).first()).toHaveCSS('min-width', '0px');
            });
        });

        test.describe('on a phone', () => {
            test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

            test('are stacked, 44px high with 12px corners, in compact density too', async ({ page }) => {
                await boot(page);
                await openForm(page, form);
                await expect.poll(async () => (await readResponses(page, form)).length).toBe(2);
                const responses = await readResponses(page, form);
                expect(responses.map(({ height, radius }) => ({ height, radius }))).toEqual([{ height: 44, radius: '12px' }, { height: 44, radius: '12px' }]);
                expect(new Set(responses.map(({ width }) => width)).size).toBe(1);
                expect(responses.find(({ destructive }) => destructive).top).toBeLessThan(responses.find(({ destructive }) => !destructive).top);
                await page.evaluate(() => { document.documentElement.dataset.sbCompactMode = 'true'; });
                expect((await readResponses(page, form)).map(({ height }) => height)).toEqual([44, 44]);
            });
        });
    });
}

test.describe('long translations', () => {
    const labels = { cancel: 'Abbrechen und zurückkehren', confirm: 'Unwiderruflich löschen und alle Dateien entfernen' };

    for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 568 }]) {
        test(`stack the responses and stay whole at ${viewport.width}px`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await boot(page);
            for (const form of ['openAlert', 'Popup']) {
                await openForm(page, form, labels);
                await expect.poll(async () => (await readResponses(page, form)).length).toBe(2);
                const responses = await readResponses(page, form);
                expect(responses.map(({ clipped }) => clipped), form).toEqual([false, false]);
                expect(responses[0].top, form).not.toBe(responses[1].top);
                await page.keyboard.press('Escape');
                await expect(page.locator(FORMS[form])).toHaveCount(0);
            }
        });
    }
});

test.describe('other buttons and rows', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test('a response in the header bar of a Dialog keeps the size and corners of an ordinary button', async ({ page }) => {
        await boot(page);
        await page.evaluate(async () => {
            const { openDialog } = await import('/scripts/sillybunny-editor/dialog.js');
            openDialog({ tier: 'dialog', title: 'Edit', content: document.createElement('p'), responses: { affirmative: { id: 'delete', label: 'Delete', appearance: 'destructive' } } });
        });
        const destructive = page.locator('.sb-dialog__header .sb-dialog__response.is-destructive');
        await expect(destructive).toHaveCSS('min-height', '38px');
        await expect(destructive).toHaveCSS('border-top-left-radius', '9px');
        await expect(destructive).toHaveCSS('background-color', await computed(page, 'background-color', 'var(--sb-destructive-button-bg)'));
    });

    test('a menu row fills under the pointer and deeper when pressed', async ({ page }) => {
        await boot(page);
        await page.locator('.sbHomeMenuButton').first().click();
        const row = page.locator('.sb-action-menu').last().getByRole('menuitem', { name: 'Help', exact: true });
        await row.hover();
        await expect(row).toHaveCSS('background-color', await computed(page, 'background-color', 'var(--sb-menu-hover-bg)'));
        await page.mouse.down();
        await expect(row).toHaveCSS('background-color', await computed(page, 'background-color', 'var(--sb-menu-active-bg)'));
        await page.mouse.move(2, 2);
        await page.mouse.up();
    });

    /** The settings of a user who selected the theme in v2.0.0, which copied its CSS of that time into them. */
    const selectedInRelease = theme => settings => {
        const { custom_css } = JSON.parse(readFileSync(new URL(`../../support/fixtures/stale-bundled-themes/destructive-buttons/${theme}.json`, import.meta.url), 'utf8'));
        Object.assign(settings.power_user, { custom_css, sb_theme_text_revision: 1 });
    };

    for (const [theme, when, settings] of ['Black Orange', 'Verdant'].flatMap(theme => [[theme, 'now', []], [theme, 'in v2.0.0', [selectedInRelease(theme)]]])) {
        test(`${theme}, whose own CSS colours buttons, leaves a destructive one red when it was selected ${when}`, async ({ page }) => {
            await boot(page, [themeSettings(theme), ...settings]);
            await openForm(page, 'Popup');
            const destructive = page.locator(`${FORMS.Popup}.is-destructive`);
            await expect(destructive).toHaveCSS('background-color', await computed(page, 'background-color', 'var(--sb-destructive-button-bg)'));
            await destructive.hover();
            await expect(destructive).toHaveCSS('color', await computed(page, 'color', 'var(--sb-destructive-button-text)'));
            await expect(destructive).toHaveCSS('background-color', await computed(page, 'background-color', 'var(--sb-destructive-button-hover-bg)'));
        });
    }

    for (const [when, settings] of [['now', []], ['in v2.0.0', [selectedInRelease('Lime')]]]) {
        test(`Lime, which sets a solid fill, draws it with the focus ring outside when it was selected ${when}`, async ({ page }) => {
            await page.emulateMedia({ contrast: 'more' });
            await boot(page, [themeSettings('Lime'), ...settings]);
            await openForm(page, 'Popup');
            const destructive = page.locator(`${FORMS.Popup}.is-destructive`);
            await expect(destructive).toHaveCSS('background-color', 'rgb(255, 147, 140)');
            await expect(destructive).toHaveCSS('color', 'rgb(0, 0, 0)');
            await expect(destructive).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
            await page.keyboard.press('Tab');
            await destructive.focus();
            await expect(destructive).toHaveCSS('outline', await computed(page, 'outline', '2px solid var(--sb-focus-ring-color)'));
            await expect(destructive).toHaveCSS('outline-offset', '1px');
            await expect(destructive).toHaveCSS('box-shadow', 'none');
        });
    }
});
