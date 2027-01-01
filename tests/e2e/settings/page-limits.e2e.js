import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { showSettingsSidebar } from '../../support/helpers/settings-phone-pane.js';
import { SERVER_ADMIN_FIXED_ROUTE, SERVER_ADMIN_FIXED } from '../../support/helpers/surfaces/server-admin-fixed.js';

const remedy = 'See docs/FEATURE-DESIGN-RULES.md § Settings Pages. Use a page of the same subject with room, move an occasional group to a subpage, merge two short pages of the category, or ask the maintainers about a separate system section.';
const backendLimits = {
    openai: { connections: 15, sampling: 31, prompting: 32, context: 14 },
    textgenerationwebui: { connections: 10, sampling: 48, prompting: 30, context: 19 },
};

async function countGroups(panel) {
    return panel.evaluate(async root => {
        const { collectSearchGroups } = await import('/scripts/sillybunny-settings-search.js');
        const visible = element => element.checkVisibility({ visibilityProperty: true })
            || (getComputedStyle(element).display === 'contents' && [...element.children].some(visible));
        return collectSearchGroups(root).map(group => ({
            name: group.title,
            count: group.rows.reduce((sum, { element }) => {
                const nestedRows = [...element.querySelectorAll('.ds-row')].filter(row => !row.querySelector('.ds-row'));
                const visibleNested = nestedRows.filter(visible).length;
                if (visibleNested) return sum + visibleNested;
                return sum + Number((!nestedRows.length || element.matches('.ds-row')) && visible(element));
            }, 0),
        }));
    });
}

test('the row count sees through nested wrappers and skips hidden settings', async ({ page }) => {
    await bootApp(page, { writes: 'stubbed' });
    await openPage(page, 'right:appearance');
    const panel = page.locator('.sb-shell-panel-active:visible');
    const before = await countGroups(panel);
    await panel.locator('[data-sb-category="theme-colors"] .ds-pref-group').first().evaluate(body => {
        const wrapper = document.createElement('div');
        wrapper.style.display = 'contents';
        wrapper.innerHTML = '<div><div class="ds-row"><input></div><div class="ds-row"><input></div><div hidden><div class="ds-row"><input></div></div></div>';
        body.append(wrapper);
    });
    const after = await countGroups(panel);
    const colors = groups => groups.find(group => group.name === 'theme colors').count;
    expect(colors(after)).toBe(colors(before) + 2);
});

async function checkPage(page, id, limit, samplingRows = 13) {
    await openPage(page, id);
    const panel = page.locator('.sb-shell-panel-active:visible');
    if (id === 'right:thumbnails') await expect(panel.getByRole('button', { name: 'Save Thumbnails', exact: true })).toBeEnabled();
    if (id === 'right:server') await panel.locator('#sb-branch-select').waitFor({ state: 'attached' });
    const groups = await countGroups(panel);
    const total = groups.reduce((sum, group) => sum + group.count, 0);
    expect(total, `${id} has no settings`).toBeGreaterThan(0);
    expect(total, `${id}: ${JSON.stringify(groups)}. ${remedy}`).toBeLessThanOrEqual(limit);
    for (const group of groups) {
        const max = id === 'left:sampling' && group.name === 'sampling' ? samplingRows : 10;
        expect(group.count, `${id} / ${group.name}: ${remedy}`).toBeLessThanOrEqual(max);
    }
}

for (const width of [1366, 390]) {
    test.describe(`Settings limits at ${width}`, () => {
        test.use({ viewport: { width, height: width === 390 ? 844 : 650 }, hasTouch: width === 390, reducedMotion: 'reduce' });

        test('Customize keeps the page list flat, and limits groups and pages', async ({ page }) => {
            test.setTimeout(120000);
            await page.route(SERVER_ADMIN_FIXED_ROUTE, route => route.fulfill({ json: SERVER_ADMIN_FIXED[new URL(route.request().url()).pathname] }));
            await bootApp(page, { writes: 'stubbed' });
            await openPage(page, 'right:appearance');
            await showSettingsSidebar(page);
            const lines = page.locator('#sb-settings-tab-list .sb-settings-separator[aria-hidden="true"]:visible');
            await expect(lines).toHaveCount(2);
            await page.locator('#sb-settings-search-toggle').click();
            const field = page.locator('#sb-settings-search-input');
            await field.fill('Visual Toggles');
            await expect(lines).toHaveCount(0);
            await field.fill('');
            await expect(lines).toHaveCount(2);
            const ids = await page.locator('button[data-sb-settings-tab]').evaluateAll(buttons => buttons.map(button => button.dataset.sbSettingsTab));
            for (const tab of ids.filter(tab => !['extensions', 'logs'].includes(tab))) {
                await checkPage(page, `right:${tab}`, 25);
            }
        });

        for (const [backend, limits] of Object.entries(backendLimits)) {
            test(`${backend} keeps its page and group limits`, async ({ page }) => {
                await bootApp(page, { writes: 'stubbed', backend, settings: settings => {
                    settings.oai_settings.chat_completion_source = 'openai';
                    settings.textgenerationwebui_settings.type = 'ooba';
                } });
                await expect(page.locator('#main_api')).toHaveValue(backend);
                for (const [tab, limit] of Object.entries(limits)) await checkPage(page, `left:${tab}`, limit, backend === 'openai' ? 13 : 14);
            });
        }
    });
}
