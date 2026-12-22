import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { testSetup } from './frontent-test-utils.js';
// SillyBunny: this spec serves its own settings, so the context route of `keepWelcomeClosed` never answers; it keeps Welcome closed itself.
import { applyWelcomeSettings } from '../support/helpers/welcome-dialog.js';

test('a fresh profile selects a non-deprecated OpenAI model', async ({ page }) => {
    const settings = JSON.parse(readFileSync(new URL('../../default/content/settings.json', import.meta.url), 'utf8'));
    settings.firstRun = false;
    applyWelcomeSettings(settings); // SillyBunny: keeps Welcome closed.
    await page.route('**/api/settings/get', async route => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
    // SillyBunny: saveSettings() requires a newer version token even when the write is discarded.
    await page.route('**/api/settings/save', route => {
        const { _version = 0 } = route.request().postDataJSON();
        return route.fulfill({ json: { result: 'ok', version: _version + 1 } });
    });
    await testSetup.awaitST({ page });

    const selectedModel = page.locator('#model_openai_select option:checked');
    await expect(selectedModel).toHaveCount(1);
    await expect(selectedModel).not.toHaveText(/deprecated/i);
});
