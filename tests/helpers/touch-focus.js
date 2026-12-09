import { expect } from '@playwright/test';
import { hasCoarsePointer } from './coarse-pointer.js';

/**
 * Expects the focus that a surface takes when it opens. A fine pointer focuses `field`. A coarse pointer (see
 * `coarse-pointer.js`) leaves `field` unfocused and focuses `fallback`, the non-text control that the policy names (a sheet's
 * title, a popup's button), when the surface has one.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} field The text field that a fine pointer focuses.
 * @param {import('@playwright/test').Locator|null} [fallback]
 */
export async function expectOpenFocus(page, field, fallback = null) {
    if (!await hasCoarsePointer(page)) {
        await expect(field).toBeFocused();
        return;
    }
    if (fallback) await expect(fallback).toBeFocused();
    await expect(field).not.toBeFocused();
}
