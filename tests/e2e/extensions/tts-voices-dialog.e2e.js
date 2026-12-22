import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

const VOICE_COUNT = 2000;
const LANGUAGES = ['en-US', 'de-DE', 'ja-JP', 'fr-FR'];

/** Opens the TTS page and makes a provider with 2,000 voices the current one. Each voice previews into `window.__previews`. */
async function openTtsWithManyVoices(page) {
    await bootApp(page, { writes: 'stubbed' });
    await openPage(page, 'right:extensions');
    const panel = page.locator('[data-sb-panel="extensions"]');
    await expect.poll(() => panel.locator('.sb-subpage-row').count(), { timeout: 30000 }).toBeGreaterThan(3);
    await panel.locator('.sb-subpage-row', { hasText: 'TTS' }).first().evaluate(element => element.click());
    const content = panel.locator('.sb-subpage-detail-content');
    await expect(content.locator('#tts_voices')).toBeVisible();
    await page.evaluate(async ({ count, languages }) => {
        const tts = await import('/scripts/extensions/tts/index.js');
        window.__previews = [];
        class ManyVoicesProvider {
            settings = {};
            settingsHtml = '<div></div>';
            async loadSettings(settings) { this.settings = settings || {}; }
            async checkReady() {}
            async onRefreshClick() {}
            async fetchTtsVoiceObjects() {
                return Array.from({ length: count }, (_, index) => ({
                    name: index === 1234 ? 'Marigold' : `Voice ${index}`,
                    voice_id: `qa-voice-${index}`,
                    lang: languages[index % languages.length],
                }));
            }
            async getVoice(name) { return { name, voice_id: name }; }
            async generateTts() { return 'data:audio/wav;base64,'; }
            previewTtsVoice(id) { window.__previews.push(id); }
        }
        tts.registerTtsProvider('QA Many Voices', ManyVoicesProvider);
        window.$('#tts_provider').val('QA Many Voices').trigger('change');
    }, { count: VOICE_COUNT, languages: LANGUAGES });
    return content;
}

/** Clicks Available Voices and measures, in the page, the time until the first voice row is painted and the long tasks meanwhile. */
async function openVoicesMeasured(page) {
    return page.evaluate(() => new Promise(resolve => {
        const longTasks = [];
        const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries().map(entry => Math.round(entry.duration))));
        observer.observe({ type: 'longtask' });
        const start = performance.now();
        document.getElementById('tts_voices').click();
        const poll = () => {
            if (!document.querySelector('.voice_preview')) {
                requestAnimationFrame(poll);
                return;
            }
            // The frame after the rows exist is the one that paints them.
            requestAnimationFrame(() => setTimeout(() => {
                observer.takeRecords().forEach(entry => longTasks.push(Math.round(entry.duration)));
                observer.disconnect();
                resolve({ openMs: Math.round(performance.now() - start), longTasks, rows: document.querySelectorAll('.voice_preview').length });
            }, 0));
        };
        poll();
    }));
}

test.describe('TTS Available Voices window', () => {
    test('a provider with 2,000 voices opens in batches, and the search filters by name, ID and language', async ({ page }, testInfo) => {
        test.slow();
        await page.setViewportSize({ width: 1280, height: 800 });
        await openTtsWithManyVoices(page);

        const cost = await openVoicesMeasured(page);
        await testInfo.attach('open-cost', { body: JSON.stringify(cost, null, 2), contentType: 'application/json' });
        console.log(`tts voices open cost: ${JSON.stringify(cost)}`);
        // The window mounts one batch; the other voices wait behind Show More.
        expect(cost.rows).toBeLessThanOrEqual(50);

        const dialog = page.getByRole('dialog', { name: 'Available Voices' });
        await expect(dialog).toBeVisible();
        const rows = dialog.locator('.voice_preview');
        await expect(rows).toHaveCount(50);
        await expect(rows.first().locator('.voice_name')).toHaveText('Voice 0');
        await expect(rows.first().locator('.voice_lang')).toHaveText('en-US');
        await expect(rows.first()).toHaveAccessibleName('en-US Voice 0');
        const showMore = dialog.getByRole('button', { name: 'Show More' });
        await expect(showMore).toBeVisible();
        await showMore.click();
        await expect(rows).toHaveCount(100);

        // The search is in the header, collapsed until the toggle opens it.
        await dialog.getByRole('button', { name: 'Search' }).click();
        const search = dialog.getByRole('searchbox');
        await expect(search).toBeFocused();

        await search.fill('marigold');
        await expect(rows).toHaveCount(1);
        await expect(rows.locator('.voice_name')).toHaveText('Marigold');
        await expect(showMore).toBeHidden();
        await expect(dialog.locator('[aria-live="polite"]')).toHaveText(`1 of ${VOICE_COUNT} results`);
        await rows.first().click();
        await expect.poll(() => page.evaluate(() => window.__previews)).toEqual(['qa-voice-1234']);

        await search.fill('qa-voice-1999');
        await expect(rows).toHaveCount(1);
        await expect(rows.locator('.voice_name')).toHaveText('Voice 1999');

        // A language matches as typed, in any case; the matches load in batches again.
        await search.fill('JA-jp');
        await expect(rows).toHaveCount(50);
        expect(await rows.locator('.voice_lang').allTextContents()).toEqual(Array(50).fill('ja-JP'));
        await expect(dialog.locator('[aria-live="polite"]')).toHaveText(`${VOICE_COUNT / 4} of ${VOICE_COUNT} results`);
        await expect(showMore).toBeVisible();

        await search.fill('no such voice');
        await expect(rows).toHaveCount(0);
        await expect(dialog.getByText('No Results Found')).toBeVisible();
        await expect(dialog.getByText('Try a different search')).toBeVisible();
        await expect(showMore).toBeHidden();

        await search.fill('');
        await expect(rows).toHaveCount(50);
        await expect(dialog.getByText('No Results Found')).toBeHidden();
    });

    test('the long list is one Tab stop, the arrow keys move between voices, and Show More focuses the first voice it adds', async ({ page }) => {
        test.slow();
        await page.setViewportSize({ width: 1280, height: 800 });
        await openTtsWithManyVoices(page);
        await page.locator('#tts_voices').click();
        const dialog = page.getByRole('dialog', { name: 'Available Voices' });
        const rows = dialog.locator('.voice_preview');
        await expect(rows).toHaveCount(50);

        await rows.first().focus();
        await page.keyboard.press('End');
        await expect(rows.nth(49)).toBeFocused();
        await page.keyboard.press('ArrowDown');
        const showMore = dialog.getByRole('button', { name: 'Show More' });
        await expect(showMore).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(rows).toHaveCount(100);
        await expect(rows.nth(50)).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(() => page.evaluate(() => window.__previews)).toEqual(['qa-voice-50']);
        expect(await rows.evaluateAll(list => list.filter(row => row.tabIndex === 0).length)).toBe(1);
    });
});
