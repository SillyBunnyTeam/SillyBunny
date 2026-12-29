import { expect, test } from '@playwright/test';
import { inEngines } from '../../support/engines.js';
import { bootWithPersonas, openPersonaList, personaList, personaListButton, savedSettings } from '../../support/helpers/persona-pages.js';

const LABELS = [
    'Persona for Each Chat', 'Show notifications on switching personas',
    'Allow multiple persona connections per character', 'Auto-lock a chosen persona to the chat',
];

test.beforeEach(({ page }) => bootWithPersonas(page));

async function openSettings(page) {
    await openPersonaList(page);
    await personaListButton(page, 'more').click();
    await page.getByRole('menuitem', { name: 'Persona Settings', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Persona Settings', exact: true });
    await expect(dialog).toBeVisible();
    return dialog;
}

inEngines(() => {
    for (const { label, use } of [
        { label: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
        { label: 'phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
    ]) {
        test.describe(`Persona Settings on a ${label}`, () => {
            test.use(use);

            test('holds the four switches, saves a change at once, and Escape closes only the dialog', async ({ page }) => {
                const dialog = await openSettings(page);
                await expect(dialog.getByRole('switch')).toHaveCount(LABELS.length);
                for (const name of LABELS) await expect(dialog.getByRole('switch', { name })).toBeVisible();
                const memory = dialog.getByRole('switch', { name: LABELS[0] });
                await expect(memory).toBeChecked();
                await memory.click();
                await expect(memory).not.toBeChecked();
                await expect.poll(() => savedSettings(page).at(-1)?.power_user.sb_persona_chat_memory).toBe(false);

                const autoLock = dialog.getByRole('switch', { name: LABELS[3] });
                const wasOn = await autoLock.isChecked();
                await autoLock.click();
                await expect.poll(() => savedSettings(page).at(-1)?.power_user.persona_auto_lock).toBe(!wasOn);

                await page.keyboard.press('Escape');
                await expect(dialog).toBeHidden();
                await expect(personaList(page)).toBeVisible();
                await expect(personaListButton(page, 'more')).toBeFocused();
            });
        });
    }
});

test('Search finds a switch of the dialog and opens the dialog', async ({ page }) => {
    await page.evaluate(() => window.SillyBunnyShell.openGlobalSearch());
    await page.locator('#sb-universal-search input').fill('Auto-lock a chosen');
    await page.locator('#sb-universal-search').getByRole('option', { name: LABELS[3] }).click();
    await expect(page.getByRole('dialog', { name: 'Persona Settings', exact: true })).toBeVisible();
});
