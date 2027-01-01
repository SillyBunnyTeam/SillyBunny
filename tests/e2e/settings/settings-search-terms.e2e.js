import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';
import { showSettingsSidebar } from '../../support/helpers/settings-phone-pane.js';

const destinations = [
    ['right:appearance', 'Customize · Appearance', [
        ['chat width', 'Page Width'], ['narrow', 'Page Width'], ['wide', 'Page Width'],
        ['dark mode', 'UI Theme'], ['light mode', 'UI Theme'],
        ['bigger text', 'Global Font Size'], ['text size', 'Global Font Size'], ['text colour', 'Main Text'],
        ['clarity margin', 'Margin Size'],
    ]],
    ['right:backgrounds', 'Customize · Backgrounds & Effects', [['transparency', 'Background Visibility']]],
    ['right:interface', 'Customize · Interface', [['draft', 'Restore User Input']]],
    ['right:chat-style', 'Customize · Chat Style', [['waifu mode', 'Visual Novel Mode']]],
    ['right:server', 'Customize · Server', [['check for updates', 'Check for Updates']]],
    ['right:thumbnails', 'Customize · Thumbnails', [['save thumbnails', 'Save Thumbnails']]],
    ['right:bars', 'Customize · Bars & Panels', [
        ['hide bar', 'Show Bottom Chat Bar'], ['toolbar', 'Show Guided Generations Bar'],
        ['input bar', 'Bottom Bar Size'], ['input history', 'Show Guided Generations Bar'], ['previous messages', 'Show Guided Generations Bar'],
    ]],
    ['right:messages', 'Customize · Messages', [
        ['autosave', 'Auto-save Message Edits'], ['Miscellaneous Reload Chat', 'Reload Chat'],
    ]],
    ['right:characters-prompts', 'Customize · Characters & Prompts', [
        ['jailbreak', 'Prefer Char. Instructions'],
        ['system prompt', 'Prefer Char. Prompt'],
    ]],
    ['right:replies', 'Customize · Replies', [
        ['swipe behaviour', 'Image Swipe Behavior'],
    ]],
    ['right:data-security', 'Customize · Data', [
        ['login', 'Account'],
    ]],
    ['left:prompting', 'Backend · Presets', [
        ['context size', 'Context Size (tokens)'], ['max tokens', 'Max Response Length (tokens)'],
        ['reply length', 'Max Response Length (tokens)'], ['autosave', 'Autosave Presets'],
    ]],
    ['left:sampling', 'Backend · Sampling', [['creativity', 'Temperature'], ['penalty frÉq', 'Frequency Penalty'], ['neutralise samplers', 'Neutralize Samplers']]],
    ['left:context', 'Backend · Formatting', [['stop sequences', 'Custom Stopping Strings']]],
];

async function openSearch(page, id) {
    await openPage(page, id);
    await showSettingsSidebar(page);
    await page.locator('#sb-settings-search-toggle').click();
    const field = page.locator('#sb-settings-search-input');
    await expect(field).toBeFocused();
    return field;
}

inEngines(() => {
    test.use({ reducedMotion: 'reduce' });

    test('Text Completion: the top bar names each setting of a shared block', async ({ page }) => {
        await bootApp(page, { writes: 'stubbed', settings: settings => { settings.main_api = 'textgenerationwebui'; } });
        await page.locator('#sb-topbar-search-toggle').click();
        const options = page.locator('#sb-universal-search-results').getByRole('option');
        await page.locator('#sb-universal-search input').fill('context size');
        await expect(options.filter({ hasText: 'Context (tokens)' })).toBeVisible({ timeout: 15000 });
        await expect(options.filter({ hasText: 'Response (tokens)' })).toHaveCount(0);
    });

    test('Russian: the top bar finds a setting by a word whose letters carry marks', async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('language', 'ru-ru'));
        await bootApp(page, { writes: 'stubbed' });
        await page.locator('#sb-topbar-search-toggle').click();
        await page.locator('#sb-universal-search input').fill('настройки');
        await expect(page.locator('#sb-universal-search-results').getByRole('option').filter({ hasText: 'Настройки STscript' }).first()).toBeVisible({ timeout: 15000 });
    });

    test.describe('Chat Completion', () => {
        test.beforeEach(async ({ page }) => {
            await bootApp(page, { writes: 'stubbed', settings: settings => { settings.main_api = 'openai'; } });
        });

        for (const [id, group, queries] of destinations) {
            test(`${group}: the sidebar and top bar find the same settings`, async ({ page }) => {
                test.setTimeout(90000);
                const tab = id.split(':')[1];
                await page.locator('#sb-topbar-search-toggle').click();
                const input = page.locator('#sb-universal-search input');
                const results = page.locator('#sb-universal-search-results');
                await expect(results.locator('.sb-search-empty')).toBeVisible();
                const options = results.getByRole('group', { name: group, exact: true }).getByRole('option');
                for (const [query, label] of queries) {
                    await input.fill(query);
                    await expect(options.filter({ hasText: label }).first(), query).toBeVisible({ timeout: 15000 });
                    await input.fill('');
                    await expect(results.locator('.sb-search-empty')).toBeVisible();
                }
                await input.press('Escape');
                const field = await openSearch(page, id);
                const panel = page.locator(`[data-sb-panel="${tab}"]`);
                const badge = page.locator(`[data-sb-settings-tab="${tab}"] .sb-settings-tab-badge`);
                for (const [query, label] of queries) {
                    await field.fill(query);
                    await expect(badge, query).toBeVisible();
                    await expect(panel.getByText(label, { exact: true }).first(), query).toBeVisible();
                    await field.fill('');
                    await expect(badge).toHaveCount(0);
                }
            });
        }

        async function openTopBarSearch(page) {
            await page.locator('#sb-topbar-search-toggle').click();
            await expect(page.locator('#sb-universal-search-results .sb-search-empty')).toBeVisible();
            return { input: page.locator('#sb-universal-search input'), options: page.locator('#sb-universal-search-results').getByRole('option') };
        }

        test('the top bar finds text inside a word', async ({ page }) => {
            const { input, options } = await openTopBarSearch(page);
            await input.fill('idth');
            await expect(options.filter({ hasText: 'Page Width' }).first()).toBeVisible({ timeout: 15000 });
            await input.fill('clarity argin');
            await expect(options.filter({ hasText: 'Margin Size' })).toHaveCount(1);
        });

        test('the top bar leaves out a group whose settings the backend hides', async ({ page }) => {
            const { input, options } = await openTopBarSearch(page);
            await input.fill('padding');
            await expect(page.locator('#sb-universal-search-results').locator('[role="option"], .sb-search-empty').first()).toBeVisible({ timeout: 15000 });
            await expect(options.filter({ hasText: 'Tokenizer & Padding' })).toHaveCount(0);
        });

        test('a jump from the top bar shows a setting that the sidebar search had filtered out', async ({ page }) => {
            const field = await openSearch(page, 'right:appearance');
            await field.fill('dark mode');
            await expect(page.locator('#chat_width_slider')).toBeHidden();
            const { input, options } = await openTopBarSearch(page);
            await input.fill('page width');
            await options.filter({ hasText: 'Page Width' }).first().click();
            await expect(page.locator('#chat_width_slider')).toBeInViewport();
            await expect(field).toHaveValue('');
        });

        test('a search with no local match opens the other section by keyboard and keeps the query', async ({ page }) => {
            const field = await openSearch(page, 'left:sampling');
            await field.fill('dark mode');
            const other = page.getByRole('button', { name: 'Show in Customize, 1 Matching Setting' });
            // The first count builds the other section's pages on demand, which can exceed the default assertion timeout in WebKit.
            await expect(other).toBeVisible({ timeout: 15000 });
            await expect(page.locator('#sb-settings-tab-list .sb-settings-tab-empty')).toBeVisible();
            await field.press('Tab');
            await expect(page.locator('#sb-settings-search-row .sb-search-entry__clear')).toBeFocused();
            await page.keyboard.press('Tab');
            await expect(other).toBeFocused();
            await page.keyboard.press('Enter');
            await expect(field).toHaveValue('dark mode');
            const tab = page.getByRole('tab', { name: 'Appearance' });
            await expect(tab).toHaveAttribute('aria-selected', 'true');
            await expect(tab.locator('.sb-settings-tab-badge')).toHaveText('1');
            await expect(page.locator('.ds-row[data-sb-editor-field="ui-theme"]')).toBeVisible();
            await expect(page.locator('#font_scale')).toBeHidden();
            await field.fill('no-such-setting-9327');
            await expect(page.locator('.sb-settings-tab-empty')).toBeVisible();
            await expect(page.locator('#sb-settings-other-results')).toHaveCount(0);
        });

        async function checkOtherSection(page) {
            const field = await openSearch(page, 'right:replies');
            await field.fill('streaming');
            await expect(page.locator('[data-sb-settings-tab="replies"] .sb-settings-tab-badge')).toBeVisible();
            const other = page.getByRole('button', { name: /^Show in Backend, \d+ Matching Settings/ });
            await expect(other).toBeVisible({ timeout: 15000 });
            const count = Number(await other.locator('.sb-settings-tab-badge').textContent());
            await other.click();
            await expect(page.locator('#sb-settings-sidebar-title')).toHaveText('Backend');
            await expect(field).toBeVisible();
            await expect(field).toHaveValue('streaming');
            const badges = page.locator('#sb-settings-tab-list .sb-settings-tab-badge');
            await expect.poll(async () => (await badges.allTextContents()).reduce((sum, n) => sum + Number(n), 0)).toBe(count);
            await expect(page.getByRole('button', { name: /^Show in Customize,/ })).toBeVisible();
            await field.fill('');
        }
        test('desktop: a search with local matches offers the total for the other section', async ({ page }) => {
            await checkOtherSection(page);
            await expect(page.locator('#sb-settings-other-results')).toHaveCount(0);
        });
        test.describe('phone', () => {
            test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
            test('a search with local matches offers the total for the other section', async ({ page }) => {
                await checkOtherSection(page);
                await expect(page.locator('#sb-settings-other-results')).toHaveCount(0);
            });
        });
    });
});
