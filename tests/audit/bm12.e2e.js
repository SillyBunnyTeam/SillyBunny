import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { openPage } from '../support/app/open.js';
import { bootSurfaceApp, openSurface } from '../support/helpers/surfaces/boot.js';
import { BUNDLED_THEME_NAMES, selectTheme } from '../support/helpers/page-contrast.js';
import { surfaceById } from '../support/helpers/surfaces/index.js';
import { inEngines } from '../support/engines.js';

const cases = [
    ...['characters', 'groups', 'persona', 'worldinfo-entries', 'agents', 'tag-manager', 'folder-manager', 'archive', 'regex-scripts', 'chat-history', 'backgrounds']
        .map(id => [`list.${id}`, 'selection-mode']),
    ...['lorebooks', 'profiles', 'regex-presets', 'quick-reply-sets'].map(id => [`dialog.window.manage-${id}`, 'selection-mode']),
    ...['openai', 'textgenerationwebui', 'kobold', 'novel', 'sysprompt', 'instruct', 'context', 'reasoning']
        .map(kind => ['dialog.window.manage-presets', kind]),
    ...['chats', 'media', 'pinned'].map(page => ['chat.conversation.details', `${page}-selecting`]),
    ['chat.roleplay.flat', 'delete-mode'],
    ['chat.conversation.timeline', undefined],
    ['list.prompt', undefined],
    ['list.databank', undefined],
];

const browserName = process.env.BROWSERS ?? 'chromium';
test.use({ browserName });

async function openSelectionSurface(page, baseURL, surface, viewport, id, stateId) {
    await bootSurfaceApp(page, baseURL, { variant: { viewport, reducedMotion: 'reduce' }, needs: surface.needs });
    if (id === 'dialog.window.manage-regex-presets') {
        await openPage(page, 'right:extensions');
        const section = page.locator('#regex_container');
        if (!await section.isVisible()) await page.locator('[data-sb-subpage-row="regex_container"]').click();
        await expect(page.locator('#regex_presets option')).toHaveCount(2);
        await page.evaluate(async () => {
            const { openManageWindow } = await import('/scripts/sillybunny-manage/manage-window.js');
            void openManageWindow('regex-presets');
        });
        await expect(page.locator('.sb-manage-row')).toHaveCount(2);
        await page.locator('.sb-manage-row').first().click({ modifiers: ['ControlOrMeta'] });
        return;
    }
    if (id === 'dialog.window.manage-presets') {
        await page.evaluate(async kind => {
            const { getPresetManager } = await import('/scripts/preset-manager.js');
            const select = getPresetManager(kind).select[0];
            select.replaceChildren(new Option('Atlas', 'Atlas'), new Option('Bestiary', 'Bestiary'));
            const { openManageWindow } = await import('/scripts/sillybunny-manage/manage-window.js');
            void openManageWindow(kind);
        }, stateId);
        await page.locator('.sb-manage-row').first().click({ modifiers: ['ControlOrMeta'] });
        return;
    }
    await openSurface(page, surface, { viewport, stateId });
    if (id === 'list.prompt' || id === 'list.databank') {
        const rowSelector = id === 'list.prompt'
            ? '.sb-prompt-row:not([data-prompt-bulk="false"]):visible'
            : '.attachmentsList .attachmentListItem:visible';
        await page.locator(rowSelector).first().press('Control+Space');
    }
    if (id === 'chat.conversation.timeline') {
        await page.evaluate(async () => {
            const { runConversationAction } = await import('/scripts/sillybunny-conversation/chrome.js');
            await runConversationAction('select-messages', {}, document.querySelector('#sb_conversation_header'));
        });
    }
}

inEngines(() => {
    for (const viewport of ['1440x900', '390x844']) {
        test.describe(`${browserName} ${viewport}`, () => {
            test.use({ hasTouch: viewport === '390x844' });

            for (const [id, stateId] of cases) {
                test(`${id} ${stateId ?? ''}`, async ({ page, baseURL }, testInfo) => {
                    const surface = surfaceById(id);
                    await openSelectionSurface(page, baseURL, surface, viewport, id, stateId);

                    const mode = page.locator('[data-selection-mode="true"]:visible').last();
                    const bar = mode.locator('.sb-selection-action-bar:visible');
                    await expect(bar).toBeVisible();
                    const checks = mode.locator('.sb-selection-check:visible:enabled');
                    await checks.evaluateAll(nodes => nodes.filter(checkbox => checkbox.checked).forEach(checkbox => checkbox.click()));
                    await expect(mode.locator('.sb-selection-check:checked')).toHaveCount(0);
                    const available = checks.last();
                    await expect(available).toBeVisible();

                    await available.click();
                    await expect(mode.locator('.sb-selection-check:checked')).toHaveCount(1);
                    await available.click();

                    const results = {};
                    for (const theme of BUNDLED_THEME_NAMES) {
                        await selectTheme(page, theme);
                        results[theme] = await mode.evaluate(async root => {
                            await document.fonts.ready;
                            const actionBar = root.querySelector('.sb-selection-action-bar');
                            const checkbox = root.querySelector('.sb-selection-check:enabled');
                            const measure = () => actionBar.getBoundingClientRect().height;
                            const empty = measure();
                            checkbox.click();
                            const selected = measure();
                            checkbox.click();
                            return [empty, selected];
                        });
                    }
                    writeFileSync(testInfo.outputPath('action-bar-theme-heights.json'), JSON.stringify(results));
                    expect(Object.entries(results).filter(([, [empty, selected]]) => empty !== selected).map(([theme]) => theme)).toEqual([]);
                });
            }
        });
    }
});
