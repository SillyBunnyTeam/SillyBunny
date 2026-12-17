import { expect, test } from '@playwright/test';
import { VIEWPORTS } from '../../support/helpers/transcript.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/**
 * The Role control of the character editor is a segmented control of radios beside a hidden `<select>` that carries the value. Only the
 * radios are a Tab stop and a named control: a stop on the select would show no focus ring, because nothing visible takes the focus.
 * Runs in the main suite on the bundled character.
 */

async function openBundledCharacterEditor(page) {
    await bootApp(page, { writes: 'stubbed' });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));
    await openPage(page, 'characters:characters');
    await page.evaluate(async () => {
        const app = await import('/script.js');
        if (!app.characters.length) await app.getCharacters();
        const index = app.characters.findIndex(character => /Seraphina/.test(character?.name ?? ''));
        app.setCharacterId(index);
        app.select_selected_character(index);
    });
    await expect(page.locator('#sb_character_editor_header')).toBeVisible();
    await expect(page.locator('.sb-boolean-radio-group[aria-label="Role"]')).toBeAttached();
}

inEngines(() => {
    for (const [name, context] of [['1440x900', VIEWPORTS.desktop], ['390x844', VIEWPORTS.phone]]) {
        test.describe(`the Role control of the character editor at ${name}`, () => {
            test.use({ ...context, contextOptions: { reducedMotion: 'reduce' } });

            test('the hidden select is inert, and Tab from the last radio does not land on it', async ({ page }) => {
                await openBundledCharacterEditor(page);
                const select = page.locator('select#depth_prompt_role');
                expect(await select.evaluate(element => element.inert)).toBe(true);
                await expect(select).toHaveAttribute('aria-hidden', 'true');
                const radios = page.locator('.sb-boolean-radio-group[aria-label="Role"] input[type="radio"]');
                await radios.last().evaluate(radio => radio.scrollIntoView({ block: 'center' }));
                await radios.last().focus();
                await page.keyboard.press('Tab');
                expect(await page.evaluate(() => document.activeElement?.id)).not.toBe('depth_prompt_role');
                await page.keyboard.press('Shift+Tab');
                await page.keyboard.press('Shift+Tab');
                expect(await page.evaluate(() => document.activeElement?.id)).not.toBe('depth_prompt_role');
            });

            test('a screen reader finds one group named Role, and each radio is named by its own option', async ({ page }) => {
                await openBundledCharacterEditor(page);
                const row = page.locator('.ds-inline-control:has(.sb-boolean-radio-group[aria-label="Role"])');
                await expect(row.getByRole('group', { name: 'Role' })).toHaveCount(1);
                await expect(row.getByRole('combobox')).toHaveCount(0);
                await expect(row.getByRole('radio')).toHaveCount(3);
                for (const option of ['System', 'User', 'Assistant']) {
                    await expect(row.getByRole('radio', { name: option, exact: true })).toHaveCount(1);
                }
                await expect(row).toMatchAriaSnapshot(`
                  - text: Role
                  - group "Role":
                    - radio "System" [checked]
                    - text: System
                    - radio "User"
                    - text: User
                    - radio "Assistant"
                    - text: Assistant
                `);
            });
        });
    }
});
