import { expect } from '@playwright/test';

/**
 * Expects the focus that a surface takes when it opens. Where the app avoids text auto-focus (a coarse pointer that no physical
 * key has unlocked since the last touch, see `public/scripts/sillybunny-editor/touch-focus.js`), `field` stays unfocused and
 * `fallback`, the non-text control that the policy names (a sheet's title, a popup's button), is focused when the surface has
 * one. Everywhere else `field` is focused. A test that presses a key before the surface opens (Escape closes the picker of an
 * earlier step) has unlocked the policy, which is why the page is asked and the pointer type alone is not enough.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} field The text field that a fine pointer focuses.
 * @param {import('@playwright/test').Locator|null} [fallback]
 */
export async function expectOpenFocus(page, field, fallback = null) {
    const avoidsTextFocus = await page.evaluate(async () => {
        const { avoidsAutoTextFocus } = await import('/scripts/sillybunny-editor/touch-focus.js');
        return avoidsAutoTextFocus();
    });
    if (!avoidsTextFocus) {
        await expect(field).toBeFocused();
        return;
    }
    if (fallback) await expect(fallback).toBeFocused();
    await expect(field).not.toBeFocused();
}
