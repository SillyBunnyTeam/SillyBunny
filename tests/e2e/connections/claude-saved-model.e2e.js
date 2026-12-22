import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';

// The Claude picker turns a saved model that it does not list into the default model when the settings load, and the next
// settings save stores that. A model that SillyBunny offered before must stay listed, so that a saved choice stays.
for (const model of ['claude-opus-4-1', 'claude-opus-4-1-20250805']) {
    test(`a saved ${model} choice stays after a load`, async ({ page }) => {
        await bootApp(page, {
            writes: 'stubbed',
            backend: 'openai',
            settings: settings => {
                settings.oai_settings = settings.oai_settings ?? {};
                Object.assign(settings.oai_settings, { chat_completion_source: 'claude', claude_model: model });
            },
        });

        expect(await page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.claude_model)).toBe(model);
        await expect(page.locator('#model_claude_select')).toHaveValue(model);
    });
}
