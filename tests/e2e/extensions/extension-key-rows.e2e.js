import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

test.use({ contextOptions: { reducedMotion: 'reduce' }, viewport: { width: 390, height: 844 }, hasTouch: true });

async function openExtension(page, title) {
    await openPage(page, 'right:extensions');
    const panel = page.locator('[data-sb-panel="extensions"]');
    await expect.poll(() => panel.locator('.sb-subpage-row').count(), { timeout: 30000 }).toBeGreaterThan(3);
    await panel.locator('.sb-subpage-row', { hasText: title }).first().evaluate(element => element.click());
    const content = panel.locator('.sb-subpage-detail-content');
    await expect(content).toHaveCount(1);
    return content;
}

/** Chooses a provider or source through the extension's own select, as its picker does. */
async function choose(page, id, value) {
    await page.evaluate(({ id, value }) => { window.$(`#${id}`).val(value).trigger('change'); }, { id, value });
}

/** Answers secret writes and reads; `fail` makes the next write fail as the server does. */
async function stubSecrets(page) {
    const state = { writes: [], stored: {}, fail: false };
    await page.route('**/api/secrets/write', async route => {
        const body = route.request().postDataJSON();
        state.writes.push({ key: body.key, value: body.value });
        if (state.fail) return route.fulfill({ status: 500, body: 'refused' });
        state.stored = { ...state.stored, [body.key]: [{ id: 'qa', value: 'sk-***', label: 'QA', active: true }] };
        return route.fulfill({ json: { id: 'qa' } });
    });
    await page.route('**/api/secrets/read', route => route.fulfill({ json: state.stored }));
    return state;
}

// WebKit sends no click after a touch press whose `pointerdown` a page cancels, and Safari is a supported baseline, so the
// key rows of Image Generation and TTS must save on a tap in every engine.
inEngines(() => {
    test.describe('the key rows of extension sources', () => {
        test('a tap on Apply saves the typed key, and the focus leaving the field keeps it', async ({ page }) => {
            await bootApp(page, { writes: 'stubbed' });
            const secrets = await stubSecrets(page);
            const content = await openExtension(page, 'TTS');
            await choose(page, 'tts_provider', 'Fish Audio');
            const input = content.locator('#fish_audio_api_key');
            const row = content.locator('.ds-row-entry--floating:has(#fish_audio_api_key)');
            const apply = row.locator('.ds-row-entry__apply');
            await input.tap();
            await input.fill('sk-qa-tap');
            await content.locator('#tts_provider_settings .ds-pref-group-heading').first().tap();
            await expect(input).not.toBeFocused();
            await expect(input).toHaveValue('sk-qa-tap');
            await expect(apply).toBeVisible();
            expect(secrets.writes).toEqual([]);
            await apply.tap();
            await expect.poll(() => secrets.writes).toEqual([{ key: 'api_key_fish_audio', value: 'sk-qa-tap' }]);
            await expect(input).toHaveValue('');
            await expect(apply).toBeHidden();
            await expect(row.locator('.ds-row-entry__status[data-state="saved"]')).toBeVisible();
        });

        test('a failed save keeps the typed key and says so under the field', async ({ page }) => {
            await bootApp(page, { writes: 'stubbed' });
            const secrets = await stubSecrets(page);
            secrets.fail = true;
            const content = await openExtension(page, 'Image Generation');
            await choose(page, 'sd_source', 'stability');
            const input = content.locator('#sd_stability_api_key');
            await input.tap();
            await input.fill('sk-qa-refused');
            await input.press('Enter');
            await expect.poll(() => secrets.writes.length).toBe(1);
            await expect(content.locator('.ds-row-entry--floating:has(#sd_stability_api_key)')).toContainText('Could not save the connection key.');
            await expect(input).toHaveValue('sk-qa-refused');
            await expect(input).toHaveAttribute('aria-invalid', 'true');
        });

        test('a TTS provider that is loaded again, or another one, never shows a key typed before', async ({ page }) => {
            await bootApp(page, { writes: 'stubbed' });
            const secrets = await stubSecrets(page);
            const tts = await openExtension(page, 'TTS');
            await choose(page, 'tts_provider', 'Azure');
            await tts.locator('#azure_tts_api_key').fill('sk-qa-azure');
            await choose(page, 'tts_provider', 'ElevenLabs');
            await expect(tts.locator('#elevenlabs_tts_api_key')).toHaveValue('');
            await choose(page, 'tts_provider', 'Azure');
            await expect(tts.locator('#azure_tts_api_key')).toHaveValue('');
            expect(secrets.writes).toEqual([]);
        });

        test('an Image Generation source never shows or saves a key typed for another source, also after a switch back', async ({ page }) => {
            await bootApp(page, { writes: 'stubbed' });
            const secrets = await stubSecrets(page);
            const content = await openExtension(page, 'Image Generation');
            await choose(page, 'sd_source', 'stability');
            const stability = content.locator('#sd_stability_api_key');
            const stabilityRow = content.locator('.ds-row-entry--floating:has(#sd_stability_api_key)');
            await stability.fill('sk-qa-stability');
            secrets.fail = true;
            await stability.press('Enter');
            await expect(stability).toHaveAttribute('aria-invalid', 'true');
            secrets.fail = false;
            await choose(page, 'sd_source', 'bfl');
            const bfl = content.locator('#sd_bfl_api_key');
            await expect(bfl).toHaveValue('');
            await bfl.press('Enter');
            await bfl.fill('sk-qa-bfl');
            await bfl.press('Enter');
            await expect.poll(() => secrets.writes.at(-1)).toEqual({ key: 'api_key_bfl', value: 'sk-qa-bfl' });
            await choose(page, 'sd_source', 'stability');
            await expect(stability).toHaveValue('');
            await expect(stabilityRow.locator('.ds-row-entry__apply')).toBeHidden();
            await expect(stability).not.toHaveAttribute('aria-invalid', 'true');
            await expect(stabilityRow).not.toContainText('Could not save the connection key.');
            expect(secrets.writes).toEqual([{ key: 'api_key_stability', value: 'sk-qa-stability' }, { key: 'api_key_bfl', value: 'sk-qa-bfl' }]);
        });
    });
});
