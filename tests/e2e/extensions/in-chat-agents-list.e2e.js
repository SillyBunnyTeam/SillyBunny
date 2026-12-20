import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { selectSampleCharacter } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { chooseAgentTemplate, expectAgentMenuIcons } from '../../support/helpers/in-chat-agents-editor.js';
import { buttonStates, expectRaisedSelectionButtons, promptButtonReference, reviewScreenshot } from '../../support/helpers/button-state-review.js';
import { assertIsolatedServer } from '../../support/helpers/maintainer-server.js';
import { expectRowMenuStartsSelection } from '../../support/helpers/row-menu-select.js';
import { selectionCheckAppearance } from '../../support/helpers/selection-check-appearance.js';
import { applyWelcomeSettings } from '../../support/helpers/welcome-dialog.js';
import { declareSearchDismissTests } from '../../support/helpers/list-search-dismiss.js';
import { toastWithText } from '../../support/helpers/toasts.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

const READS = new Set([
    '/api/settings/get', '/api/characters/all', '/api/characters/get', '/api/characters/chats', '/api/groups/all',
    '/api/backgrounds/all', '/api/avatars/get', '/api/stats/get', '/api/secrets/read', '/api/secrets/settings',
    '/api/users/me', '/api/extensions/discover', '/api/worldinfo/get', '/api/worldinfo/list', '/api/themes/all',
    '/api/presets/list', '/api/in-chat-agents/groups/list', '/api/chats/search',
]);
// At 1440px the list is a wide settings page: its frame is an AdwClamp of the room between the page insets, in a pane that is the window less the sidebar. At 390px mobile editors fill the pane without outer gutters.
const selectionLayout = {
    1440: { titleX: 92, descriptionRight: 1063, truncated: false },
    390: { titleX: 92, descriptionRight: 360, truncated: false },
};

// The context route below records the writes and is their guard, so they are real unless a test has it stubbed instead.
async function openAgents(page, baseURL, width = 1440, { withChat = false, writes: writeMode = 'real', accountStorage = {} } = {}) {
    const origin = new URL(baseURL).origin;
    assertIsolatedServer(baseURL, 'Agents');
    const writes = [];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: 1000 });
    await page.context().route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (!url.pathname.startsWith('/api/') || request.method() === 'GET') return route.fallback();
        if (READS.has(url.pathname) || url.pathname.startsWith('/api/tokenizers/')) return route.fallback();
        if (/^\/api\/chats\/(?:group\/)?get$/.test(url.pathname) && request.postDataJSON()?.allow_create !== true) return route.fallback();
        writes.push({ path: url.pathname, body: request.postData() });
        return route.fulfill({ json: url.pathname === '/api/settings/save' ? { result: 'ok' } : {} });
    });
    await page.context().route('**/api/horde/text-models', route => route.fulfill({ json: [] }));
    await page.addInitScript(() => {
        window.__agentsMaxDialogs = 0;
        document.addEventListener('DOMContentLoaded', () => {
            new MutationObserver(() => {
                window.__agentsMaxDialogs = Math.max(window.__agentsMaxDialogs, document.querySelectorAll('dialog[open]').length);
            }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
            const style = document.createElement('style');
            style.textContent = ':is(#toast-container, #sb-toast-overlay) { display: none !important; }';
            document.head.append(style);
        });
    });
    await bootApp(page, { writes: writeMode, backend: 'openai', settings: settings => {
        applyWelcomeSettings(settings);
        settings.accountStorage = { ...settings.accountStorage, ...accountStorage };
    } });
    if (withChat) await selectSampleCharacter(page);
    await page.evaluate(async () => {
        window.$('#themes').val('Libadwaita Dark').trigger('change');
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        store.loadAgents(['Alpha', 'Bravo', 'Charlie'].map((name, index) => ({
            ...store.createDefaultAgent(), id: `qa-${name.toLowerCase()}`, name: `QA ${name}`, prompt: 'QA prompt',
            description: 'QA description for truncation and alignment', category: 'custom', phase: 'pre', enabled: false,
            favorite: index === 0, injection: { role: 0, order: index * 10, position: 0, depth: 0, scan: false },
        })));
        store.setGlobalSettings({ enabled: true, separateRecentChats: false });
        (await import('/scripts/extensions/in-chat-agents/ui/agent-list.js')).refreshAgentsPanels();
    });
    await openPage(page, 'left:agents');
    const root = page.locator('.ica-agents-editor');
    await expect(root).toBeVisible();
    // A saved filter can hide every row, and the list then says so.
    await expect(root.locator('.ica-agent-row[data-agent-id="qa-bravo"], .sb-status-page')).toBeVisible();
    writes.length = 0;
    return { root, writes, errors, saves: () => writes.filter(write => write.path === '/api/in-chat-agents/save') };
}

async function menu(page, root, label = 'Agents Menu') {
    await root.getByRole('button', { name: label, exact: true }).click();
    await expectAgentMenuIcons(page);
    if (label === 'Agents Menu') expect(await page.getByRole('menuitem').count()).toBeLessThanOrEqual(12);
    return page.getByRole('menuitem');
}

async function selectMode(page, root) {
    await menu(page, root);
    await page.getByRole('menuitem', { name: 'Select', exact: true }).click();
    await expect(root.locator('.sb-selection-title')).toHaveText('0 selected');
}

async function back(root) {
    await root.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(root).toHaveAttribute('data-open', 'false');
}

async function openMenuPage(page, root, label) {
    await menu(page, root);
    await page.getByRole('menuitem', { name: label, exact: true }).click();
}

async function searchAgents(root, query) {
    const search = root.getByRole('searchbox', { name: 'Search Agents', exact: true });
    if (!await search.isVisible()) await root.getByRole('button', { name: 'Search Agents', exact: true }).click();
    await search.fill(query);
}

test('stage headings match Connections group headings and categories are smaller plain labels', async ({ page, baseURL }) => {
    const { root } = await openAgents(page, baseURL);
    const typography = selector => page.locator(selector).first().evaluate(node => {
        const style = getComputedStyle(node);
        return { size: style.fontSize, weight: style.fontWeight, color: style.color };
    });
    const stage = await typography('.ica-agents-stage:visible');
    const category = await typography('.ica-agents-category');
    await openPage(page, 'left:connections');
    const connections = await typography('.sb-connections-panel .ds-pref-group-heading');
    expect(stage).toEqual(connections);
    expect(parseFloat(category.size)).toBeLessThan(parseFloat(stage.size));
    expect(category.weight).toBe('400');
    expect(category.color).not.toBe(stage.color);
    await expect(root.locator('.ica-agents-category')).toHaveText(['Custom', 'Custom']);
});

for (const width of [1440, 390]) {
    test(`${width}px Agents selection header is as tall as the list header`, async ({ page, baseURL }) => {
        const { root } = await openAgents(page, baseURL, width);
        await openPage(page, 'left:agents');
        const height = selector => root.locator(selector).first().evaluate(node => node.getBoundingClientRect().height);
        const listHeader = await height('.sb-list-header');
        expect(listHeader).toBe(60);
        await selectMode(page, root);
        expect(await height('.ica-agents-selection-header')).toBe(listHeader);
        expect(await height('.ica-agents-selection-header .sb-selection-header')).toBeLessThanOrEqual(listHeader);
    });

    test(`${width}px category icons share the grip centre in closed and narrow open lists`, async ({ page, baseURL }, testInfo) => {
        const { root, saves } = await openAgents(page, baseURL, width);
        const samples = [];
        for (const state of ['closed', 'open']) {
            if (state === 'open') {
                await root.locator('[data-sb-list-key="agent:qa-bravo"]').click();
                await expect(root.locator('.ica-agent-detail')).toBeVisible();
                // Phones normally hide the sidebar entirely; also exercise its narrow split presentation.
                await root.evaluate(node => { node.dataset.collapsed = 'false'; });
            }
            const rows = await root.locator('.ica-agent-row').evaluateAll(rows => rows.map(row => {
                const centre = selector => {
                    const box = row.querySelector(selector).getBoundingClientRect();
                    return box.top + box.height / 2;
                };
                return { icon: centre('.ds-entity-row__avatar i'), grip: centre('.ds-entity-row__grip') };
            }));
            samples.push({ state, rows });
            await reviewScreenshot(page, `list-icons-${width}-${state}`);
            for (const row of rows) expect.soft(Math.abs(row.icon - row.grip), `${state} icon/grip`).toBeLessThanOrEqual(1);
        }
        await testInfo.attach('icon centres', { body: JSON.stringify(samples), contentType: 'application/json' });
        expect(saves()).toHaveLength(0);
    });

    test(`${width}px Agents selection raises both header text buttons, Select All like Cancel`, async ({ page, baseURL }, testInfo) => {
        const { root, saves } = await openAgents(page, baseURL, width);
        const reference = await promptButtonReference(page);
        await openPage(page, 'left:agents');
        await selectMode(page, root);
        const selection = {
            cancel: await buttonStates(root.locator('.sb-selection-cancel')),
            save: await buttonStates(root.locator('.sb-selection-select-all')),
        };
        await reviewScreenshot(page, `selection-agents-${width}`);
        await testInfo.attach('selection button states', { body: JSON.stringify({ reference, selection }), contentType: 'application/json' });
        await expectRaisedSelectionButtons(page, selection, reference);
        expect(saves()).toHaveLength(0);
    });

    test(`${width}px the Select All button of the Agents selection keeps a focus indicator in forced colours`, async ({ page, baseURL }) => {
        const { root } = await openAgents(page, baseURL, width);
        await selectMode(page, root);
        await page.emulateMedia({ forcedColors: 'active' });
        await root.locator('.sb-selection-select-all').focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        const focus = await root.locator('.sb-selection-select-all').evaluate(node => ({ outline: getComputedStyle(node).outlineStyle, shadow: getComputedStyle(node).boxShadow }));
        expect(focus.outline !== 'none' || focus.shadow !== 'none').toBe(true);
    });
}

for (const width of [1440, 390]) {
    test(`${width}px prompt and feedback previews use Window frames and one scroll area`, async ({ page, baseURL }) => {
        const { root, saves, errors } = await openAgents(page, baseURL, width, { writes: 'stubbed' });
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.evaluate(async () => {
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const app = await import('/script.js');
            const promptAgent = store.getAgentById('qa-bravo');
            promptAgent.prompt = `${Array.from({ length: 150 }, (_, index) => `Prompt line ${index + 1}`).join('\n')}\nlast prompt sentinel`;
            app.chat.splice(0, app.chat.length, {
                name: 'QA Assistant',
                is_user: false,
                mes: 'Preview feedback fixture.',
                extra: {
                    inChatAgentCompanionResults: {
                        'qa-bravo': {
                            status: 'done',
                            content: `${Array.from({ length: 80 }, (_, index) => `Feedback line ${index + 1}`).join('\n')}\nlast feedback sentinel`,
                        },
                    },
                },
            });
            promptAgent.execution = 'inline';
            (await import('/scripts/extensions/in-chat-agents/ui/agent-list.js')).refreshAgentsPanels();
        });

        const row = root.locator('.ica-agent-row[data-agent-id="qa-bravo"]');
        await menu(page, row, 'Agent Menu');
        const preview = page.getByRole('menuitem', { name: 'Preview Prompt in Context', exact: true });
        await expect(preview.locator(':scope > i')).toHaveClass(/fa-file-lines/);
        await expect(page.getByRole('menuitem', { name: 'Preview Prompt', exact: true })).toHaveCount(0);
        await preview.click();
        const promptDialog = page.locator('dialog[open]');
        await expect(promptDialog).toHaveClass(/sb-dialog--window/);
        await expect(promptDialog.locator('.sb-dialog__title')).toHaveText('Preview Prompt in Context');
        await expect(promptDialog.locator('.popup-button-close')).toBeVisible();
        await expect(promptDialog.locator('.popup-button-ok')).toBeHidden();
        const promptBody = promptDialog.locator('.popup-content');
        await expect(promptBody.locator('pre')).toContainText('last prompt sentinel');
        await expect.poll(() => promptBody.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
        expect(await promptBody.locator('pre').evaluate(node => getComputedStyle(node).overflowY)).toBe('visible');
        await promptBody.evaluate(node => node.scrollTop = node.scrollHeight);
        expect(await promptBody.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
        await promptDialog.locator('.popup-button-close').click();
        await expect(promptDialog).toHaveCount(0);

        await page.evaluate(async () => {
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const agent = store.getAgentById('qa-bravo');
            agent.execution = 'companion';
            agent.category = 'companion';
            agent.companion.feedback.enabled = true;
            (await import('/scripts/extensions/in-chat-agents/ui/agent-list.js')).refreshAgentsPanels();
        });
        await menu(page, row, 'Agent Menu');
        const feedback = page.getByRole('menuitem', { name: 'Preview Feedback', exact: true });
        await expect(feedback.locator(':scope > i')).toHaveClass(/fa-file-lines/);
        await feedback.click();
        const feedbackDialog = page.locator('dialog[open]');
        await expect(feedbackDialog).toHaveClass(/sb-dialog--window/);
        await expect(feedbackDialog.locator('.sb-dialog__title')).toHaveText('Preview Feedback');
        await expect(feedbackDialog.locator('.popup-button-close')).toBeVisible();
        await expect(feedbackDialog.locator('.ica--prompt-preview pre')).toContainText('last feedback sentinel');
        await feedbackDialog.locator('.popup-button-close').click();
        await expect(feedbackDialog).toHaveCount(0);
        expect(saves()).toHaveLength(0);
        expect(errors).toEqual([]);
    });
}

test('search header toggle, Ctrl+F, type-to-search and Escape follow the prompt list pattern', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    const trigger = root.getByRole('button', { name: 'Search Agents', exact: true });
    const search = root.getByRole('searchbox', { name: 'Search Agents', exact: true });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
    await expect(search).toBeFocused();
    await search.fill('Bravo');
    await expect(root.locator('.ica-agent-row')).toHaveCount(1);
    await root.locator('.ica-agent-row').first().focus();
    await expect(search).toBeVisible();
    await search.focus();
    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(root.locator('.ica-agent-row')).toHaveCount(4);
    await root.locator('[data-sb-list-key="agent:qa-bravo"]').focus();
    await page.keyboard.type('B');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('B');
    await page.keyboard.press('Escape');
    await trigger.press('Control+f');
    await expect(search).toBeFocused();
    await trigger.click();
    await expect(search).toBeHidden();
    await trigger.click();
    await root.locator('.ica-agent-row').first().focus();
    await expect(search).toBeHidden();
    await expect(root.locator('.ica-agent-row').first()).toBeFocused();
    await openMenuPage(page, root, 'Settings');
    await back(root);
    expect(saves()).toHaveLength(0);
});

for (const width of [1440, 390]) {
    test(`${width}px search entry shows Clear Entry only with text, clears and keeps the bar open, and Escape then closes it`, async ({ page, baseURL }) => {
        const { root, saves } = await openAgents(page, baseURL, width);
        const trigger = root.getByRole('button', { name: 'Search Agents', exact: true });
        const search = root.getByRole('searchbox', { name: 'Search Agents', exact: true });
        const entry = root.locator('.ica-agents-search > .sb-search-entry[data-variant="bar"]');
        const clear = entry.getByRole('button', { name: 'Clear Entry', exact: true });
        await trigger.click();
        await expect(entry).toBeVisible();
        await expect(entry.locator('input.ica-agents-search-input')).toHaveCount(1);
        await expect(clear).toBeHidden();
        await search.fill('Bravo');
        await expect(clear).toBeVisible();
        await expect(clear).toHaveAttribute('title', 'Clear Entry');
        await expect(root.locator('.ica-agent-row')).toHaveCount(1);
        await clear.click();
        await expect(search).toHaveValue('');
        await expect(search).toBeFocused();
        await expect(clear).toBeHidden();
        await expect(entry).toBeVisible();
        await expect(root.locator('.ica-agent-row')).toHaveCount(4);
        await search.fill('Bravo');
        await expect(root.locator('.ica-agent-row')).toHaveCount(1);
        await page.keyboard.press('Escape');
        await expect(search).toBeHidden();
        await expect(trigger).toBeFocused();
        await expect(root.locator('.ica-agent-row')).toHaveCount(4);
        expect(saves()).toHaveLength(0);
    });
}

test('the Agents On switch turns agents off and on at the first press while an empty search bar holds the focus', async ({ page, baseURL }) => {
    const { root } = await openAgents(page, baseURL);
    const search = root.getByRole('searchbox', { name: 'Search Agents', exact: true });
    const globalSwitch = root.getByRole('switch', { name: 'Agents On', exact: true });
    const agentsOn = () => page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/agent-store.js')).areAgentsGloballyEnabled());
    await root.getByRole('button', { name: 'Search Agents', exact: true }).click();
    await expect(search).toBeFocused();
    await expect(globalSwitch).toBeChecked();
    // The press ends the empty search, which redraws the header while the click is still on its way to the switch.
    await globalSwitch.click();
    await expect(search).toBeHidden();
    await expect(globalSwitch).not.toBeChecked();
    expect(await agentsOn()).toBe(false);
    await globalSwitch.click();
    await expect(globalSwitch).toBeChecked();
    expect(await agentsOn()).toBe(true);
});

for (const width of [1440, 390]) {
    test(`${width}px filters live beside search and end with it, and the search toggle is pressed while the field is shown`, async ({ page, baseURL }) => {
        const { root, saves } = await openAgents(page, baseURL, width);
        const trigger = root.getByRole('button', { name: 'Search Agents', exact: true });
        const filter = root.getByRole('button', { name: 'Filter Agents', exact: true });
        const search = root.getByRole('searchbox', { name: 'Search Agents', exact: true });
        await menu(page, root);
        await expect(page.getByRole('menuitemcheckbox')).toHaveCount(0);
        await expect(page.getByRole('menuitem', { name: 'Settings', exact: true }).locator('i')).toHaveClass(/fa-gear/);
        await page.keyboard.press('Escape');
        await expect(filter).toBeHidden();
        await expect(trigger).toHaveAttribute('aria-pressed', 'false');
        await trigger.click();
        await expect(trigger).toHaveAttribute('aria-pressed', 'true');
        await expect(filter).toBeVisible();
        await expect(root.locator('.ica-agents-search').getByRole('button', { name: 'Filter Agents', exact: true })).toBeVisible();
        await menu(page, root, 'Filter Agents');
        await expect(page.getByRole('menuitem')).toHaveCount(0);
        await expect(page.getByRole('menuitemcheckbox')).toHaveCount(7);
        await page.getByRole('menuitemcheckbox', { name: 'Only Agents That Are On', exact: true }).click();
        await expect(filter).toHaveAttribute('aria-pressed', 'true');
        await expect(trigger).toHaveAttribute('aria-pressed', 'true');
        await expect(root.locator('.sb-status-page').getByRole('heading')).toHaveText('No Results Found');
        await trigger.click();
        await expect(search).toBeHidden();
        await expect(trigger).toHaveAttribute('aria-pressed', 'false');
        await expect(root.locator('.ica-agent-row')).toHaveCount(4);
        expect(await page.evaluate(async () => (await import('/scripts/util/AccountStorage.js')).accountStorage.getItem('ica--agent-list-only-on'))).toBe('false');
        await trigger.click();
        await expect(filter).toHaveAttribute('aria-pressed', 'false');
        await menu(page, root, 'Filter Agents');
        await expect(page.getByRole('menuitemcheckbox', { name: 'Only Agents That Are On', exact: true })).toHaveAttribute('aria-checked', 'false');
        await page.getByRole('menuitemcheckbox', { name: 'Tracker', exact: true }).click();
        await expect(filter).toHaveAttribute('aria-pressed', 'true');
        await search.fill('QA ');
        await page.keyboard.press('Escape');
        await expect(search).toBeHidden();
        await expect(trigger).toHaveAttribute('aria-pressed', 'false');
        await expect(root.locator('.ica-agent-row')).toHaveCount(4);
        await trigger.click();
        await expect(search).toHaveValue('');
        await expect(filter).toHaveAttribute('aria-pressed', 'false');
        await menu(page, root, 'Filter Agents');
        await expect(page.getByRole('menuitemcheckbox', { name: 'Tracker', exact: true })).toHaveAttribute('aria-checked', 'false');
        expect(saves()).toHaveLength(0);
    });

    test(`${width}px an Only Agents That Are On filter that the account saved opens the search bar when the list is built`, async ({ page, baseURL }) => {
        const { root } = await openAgents(page, baseURL, width, { accountStorage: { 'ica--agent-list-only-on': 'true' } });
        const trigger = root.getByRole('button', { name: 'Search Agents', exact: true });
        await expect(root.locator('.ica-agents-search')).toBeVisible();
        await expect(trigger).toHaveAttribute('aria-pressed', 'true');
        await expect(root.getByRole('button', { name: 'Filter Agents', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect(root.locator('.ica-agent-row')).toHaveCount(0);
        await trigger.click();
        await expect(root.locator('.ica-agent-row')).toHaveCount(4);
    });

    declareSearchDismissTests({
        label: `${width}px the search bar`,
        focusable: true,
        filter: true,
        setup: async ({ page, baseURL }) => {
            const { root } = await openAgents(page, baseURL, width);
            const field = root.locator('.ica-agents-search');
            const filterButton = field.getByRole('button', { name: 'Filter Agents', exact: true });
            const tracker = page.getByRole('menuitemcheckbox', { name: 'Tracker', exact: true });
            const onlyOn = page.getByRole('menuitemcheckbox', { name: 'Only Agents That Are On', exact: true });
            return {
                page,
                reveal: () => root.getByRole('button', { name: 'Search Agents', exact: true }).click(),
                field,
                input: root.getByRole('searchbox', { name: 'Search Agents', exact: true }),
                sort: filterButton,
                menuRole: 'menuitemcheckbox',
                // The menu holds filters only: a category is turned on and off again, so the menu is used and the filters stay at their defaults.
                chooseSort: async () => {
                    await tracker.click();
                    await filterButton.click();
                    await tracker.click();
                },
                outside: root.locator('.sb-list-header').first(),
                focusable: root.getByRole('button', { name: 'Agents Menu', exact: true }),
                filter: {
                    apply: async () => {
                        await filterButton.click();
                        await onlyOn.click();
                    },
                    expectOn: () => expect(root.locator('.ica-agent-row')).toHaveCount(0),
                    expectOff: () => expect(root.locator('.ica-agent-row')).toHaveCount(4),
                },
            };
        },
    });

    test(`${width}px template pickers group and search inline/companion templates; empty status actions remain reachable`, async ({ page, baseURL }) => {
        const { root, saves } = await openAgents(page, baseURL, width);
        for (const { companion, label } of [
            { companion: false, label: 'New Agent From Template…' },
            { companion: true, label: 'New Companion From Template…' },
        ]) {
            await menu(page, root, 'Add Agent');
            await page.getByRole('menuitem', { name: label, exact: true }).click();
            const picker = page.getByRole('dialog', { name: label.slice(0, -1), exact: true });
            await expect(picker.getByRole('combobox')).toBeFocused();
            if (width === 390) {
                const handleLayer = await page.locator('.ica--tpanel-handle').evaluate(node => Number.parseInt(getComputedStyle(node).zIndex, 10));
                const overlayLayer = await page.evaluate(() => Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sb-z-overlay'), 10));
                expect(handleLayer).toBeLessThan(overlayLayer);
            }
            const headings = await picker.locator('.sb-picker__group-heading').allTextContents();
            expect(headings.some(heading => heading.includes(' · '))).toBe(true);
            await expect(picker.getByRole('option').filter({ hasText: /Pathfinder|Anti-Slop Regex|Director Core|NSFW Mode/ })).toHaveCount(0);
            const first = picker.getByRole('option').first();
            const name = await first.locator('.sb-picker__label').textContent();
            await expect(first.locator('.sb-picker__subtitle')).not.toBeEmpty();
            await picker.getByRole('combobox').fill(name);
            await expect(picker.getByRole('option')).toHaveCount(1);
            await picker.getByRole('option').click();
            await expect(root.locator('[data-sb-section="companion-output"]')).toBeVisible({ visible: companion });
            await back(root);
            expect(saves()).toHaveLength(0);
        }
        await page.evaluate(async () => {
            (await import('/scripts/extensions/in-chat-agents/agent-store.js')).loadAgents([]);
            (await import('/scripts/extensions/in-chat-agents/ui/agent-list.js')).refreshAgentsPanels();
        });
        await expect(root.locator('.ica-agent-row, .ica-agents-group')).toHaveCount(0);
        const status = root.locator('.sb-status-page');
        await expect(status.getByRole('heading')).toHaveText('No Agents');
        await expect(status.locator('.sb-status-page__description')).toHaveCount(0);
        const secondary = status.getByRole('button', { name: 'New Agent From Template…', exact: true });
        await expect(secondary).toHaveCSS('border-radius', '9px');
        await expect(secondary).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        expect(await secondary.evaluate(button => getComputedStyle(button).border)).toMatch(/^0px none/);
        await status.getByRole('button', { name: 'New Agent', exact: true }).click();
        await expect(root.locator('.ica-agent-detail')).toBeVisible();
        await back(root);
        await status.getByRole('button', { name: 'New Agent From Template…', exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'New Agent From Template', exact: true })).toBeVisible();
        await page.keyboard.press('Escape');
        expect(saves()).toHaveLength(0);
    });
}

for (const width of [1440, 390]) {
    test(`${width}px Agents list colours and bottom inset match the prompt editor list`, async ({ page, baseURL }) => {
        const { root } = await openAgents(page, baseURL, width);
        const read = (panel, selectors) => page.evaluate(({ panel, selectors }) => {
            const host = document.querySelector(`[data-sb-panel="${panel}"]`);
            const visible = selector => [...host.querySelectorAll(selector)].find(node => node.getClientRects().length);
            const pick = (selector, props) => {
                const style = getComputedStyle(visible(selector));
                return Object.fromEntries(props.map(prop => [prop, style.getPropertyValue(prop)]));
            };
            const card = host.querySelector('.sb-list-editor').getBoundingClientRect();
            const scroller = host.querySelector('.sb-shell-panel-scroller').getBoundingClientRect();
            return {
                // The Agents box keeps its 1px border until the Agents list takes the shared boxed list, which has none (checked below).
                box: pick(selectors.box, ['background-color', 'border-radius']),
                // The count is hidden below a 400px list (by design), so phones compare everything else.
                token: selectors.token ? pick(selectors.token, ['background-color', 'color', 'font-size']) : null,
                menu: pick(selectors.menu, ['background-color', 'border-top-width']),
                bottomInset: Math.round(scroller.bottom - card.bottom),
            };
        }, { panel, selectors });
        const withToken = width >= 768;
        if (withToken) await root.locator('.ica-agent-row .ica-agent-token').first().waitFor();
        const agents = await read('agents', { box: '.ica-agents-box', token: withToken && '.ica-agent-row .ica-agent-token', menu: '.ica-agent-row .ds-entity-row__button' });
        expect(await root.locator('.ica-agent-row > .ds-entity-row__badge').first().evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
        await openPage(page, 'left:editor');
        await expect(page.locator('[data-sb-panel="editor"] .sb-prompt-row').first()).toBeVisible();
        const prompt = await read('editor', { box: '.sb-prompt-box', token: withToken && '.sb-prompt-token', menu: '.sb-prompt-row-menu' });
        expect(agents).toEqual(prompt);
        await expect(page.locator('[data-sb-panel="editor"] .sb-prompt-box').first()).toHaveCSS('border-top-width', '0px');
    });
}

for (const width of [1440, 768, 390, 360]) {
    test(`${width}px Agents list alignment, tooltips, adaptive metadata and accessibility`, async ({ page, baseURL }) => {
        const { root, errors } = await openAgents(page, baseURL, width);
        await expect(page.locator('#ica--agentList, #ica--agentTabs, #ica--bulkBar, .ica--quick-section, .ica--template-browser')).toHaveCount(0);
        for (const label of ['Add Agent', 'Agents Menu', 'Search Agents']) {
            expect(await root.getByRole('button', { name: label, exact: true }).evaluate(node => node.title || node.getAttribute('data-sttt--title'))).toBe(label);
        }
        const rows = root.locator('.ica-agent-row');
        expect(await rows.count()).toBe(4);
        expect(await rows.locator(':scope > .ds-entity-row__grip').count()).toBe(await rows.count());
        await expect(root.locator('.ica-agent-row[data-saved="false"], .ica-agents-fixed')).toHaveCount(0);
        await expect(root.locator('[data-sb-list-key^="pinned:"] .ica-agent-grip-placeholder')).toHaveAttribute('aria-hidden', 'true');
        await expect(root.locator('.ica-agents-stage:visible')).toHaveText(['Pinned', 'Before Reply']);
        await expect(root.locator('.ica-agents-category')).toHaveText(['Custom', 'Custom']);
        await expect(root.getByRole('searchbox', { name: 'Search Agents', exact: true })).toBeHidden();
        const geometry = await root.evaluate(node => ({ scroll: node.scrollWidth, client: node.clientWidth }));
        expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
        await expect(rows.first()).toHaveAttribute('aria-description', /tokens/);
        await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
        await page.evaluate(() => document.documentElement.style.setProperty('--mainFontSize', '32px'));
        expect(await root.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        await page.evaluate(() => document.documentElement.style.removeProperty('--mainFontSize'));
        await openMenuPage(page, root, 'Settings');
        await expect(root.locator('#ica--helperPrefillMessages')).toBeVisible();
        const sidebarWidth = await root.locator('.sb-list-editor__sidebar').evaluate(node => node.clientWidth);
        expect(sidebarWidth >= 400 || await root.locator('.ica-agent-token:visible').count() === 0).toBe(true);
        expect(await root.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
        await back(root);
        await openMenuPage(page, root, 'Agent Groups');
        await expect(root.getByRole('button', { name: 'Save Agents as Group…', exact: true })).toHaveClass(/ds-button-row/);
        expect(await root.getByRole('button', { name: 'Turn On', exact: true }).first().evaluate(node => getComputedStyle(node).whiteSpace)).toBe('nowrap');
        await back(root);
        expect(errors).toEqual([]);
        expect(await page.evaluate(() => window.__agentsMaxDialogs)).toBeLessThanOrEqual(1);
    });
}

for (const width of [1440, 390]) {
    /** Saves a new agent made from a template and returns to the list, where its row is. */
    const saveTemplateAgent = async (page, root, saves) => {
        const name = await chooseAgentTemplate(page, root);
        await root.locator('.ica-agent-detail').getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(() => saves().length).toBe(1);
        const id = JSON.parse(saves()[0].body).id;
        await back(root);
        const saved = root.locator(`[data-sb-list-key="agent:${id}"]`);
        await expect(saved).toHaveAttribute('data-saved', 'true');
        return { saved, name };
    };

    test(`${width}px a template draft stays unsaved until Save`, async ({ page, baseURL }) => {
        const { root, saves, errors } = await openAgents(page, baseURL, width);
        await chooseAgentTemplate(page, root);
        await expect(root.locator('.ica-agent-detail')).toBeVisible();
        await expect(page.locator('dialog[open]')).toHaveCount(0);
        await back(root);
        expect(saves()).toHaveLength(0);
        expect(errors).toEqual([]);
    });

    test(`${width}px a template that is already Added opens its existing copy`, async ({ page, baseURL }) => {
        const { root, saves, errors } = await openAgents(page, baseURL, width);
        const { name } = await saveTemplateAgent(page, root, saves);
        await menu(page, root, 'Add Agent');
        await page.getByRole('menuitem', { name: 'New Agent From Template…', exact: true }).click();
        const picker = page.getByRole('dialog', { name: 'New Agent From Template', exact: true });
        await picker.getByRole('combobox').fill(name);
        const option = picker.getByRole('option').filter({ has: page.getByText(name, { exact: true }) });
        await expect(option.locator('.sb-picker__subtitle')).toHaveText(/^Added(?: · |$)/);
        await option.click();
        await expect(root.locator('.ica-agent-detail').getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
        await back(root);
        expect(saves()).toHaveLength(1);
        expect(errors).toEqual([]);
    });

    test(`${width}px Delete of the sole copy of a template agent asks first and removes the row`, async ({ page, baseURL }) => {
        const { root, writes, saves, errors } = await openAgents(page, baseURL, width);
        const { saved } = await saveTemplateAgent(page, root, saves);
        await menu(page, saved, 'Agent Menu');
        await page.getByRole('menuitem', { name: 'Delete…', exact: true }).click();
        await expect(page.locator('dialog[open] .popup-button-cancel')).toBeFocused();
        await expect(page.locator('dialog[open]')).toContainText('Delete Agent');
        await expect(page.locator('dialog[open]')).toContainText('Deleting an agent turns it off everywhere and cannot be undone.');
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect(saved).toHaveCount(0);
        await expect(root.locator('.ica-agent-row[data-saved="false"]')).toHaveCount(0);
        expect(writes.filter(write => write.path === '/api/in-chat-agents/delete')).toHaveLength(1);
        expect(errors).toEqual([]);
    });

    test(`${width}px the secondary click, the Menu key and Shift+F10 on an agent open its menu, whose Select item starts selection with that agent`, async ({ page, baseURL }) => {
        const { root } = await openAgents(page, baseURL, width);
        await expectRowMenuStartsSelection(page, { row: root.locator('.ica-agent-row[data-agent-id="qa-bravo"]'), root });
        await expect(root.locator('.sb-selection-title')).toHaveText('1 selected');
    });

    test(`${width}px the selection check of a row is a round check that a click sets and clears`, async ({ page, baseURL }) => {
        const { root } = await openAgents(page, baseURL, width);
        await selectMode(page, root);
        const selectionCheck = root.locator('.ica-agent-row[data-agent-id="qa-bravo"] .sb-selection-check');
        await selectionCheck.locator('xpath=..').click();
        await expect(selectionCheck).toBeChecked();
        const checkMetrics = await selectionCheck.evaluate(element => {
            const bounds = element.getBoundingClientRect();
            const radius = getComputedStyle(element).borderRadius;
            const row = element.parentElement;
            const rowBounds = row.getBoundingClientRect();
            const title = row.querySelector('.ds-entity-row__title');
            const description = row.querySelector('.ds-entity-row__subtitle');
            return {
                width: bounds.width, height: bounds.height, radius: parseFloat(radius) * (radius.endsWith('%') ? bounds.width / 100 : 1),
                titleX: title.getBoundingClientRect().x - rowBounds.x,
                description: description ? { right: description.getBoundingClientRect().right - rowBounds.x, truncated: description.scrollWidth > description.clientWidth } : null,
            };
        });
        expect(checkMetrics.width).toBe(28);
        expect(checkMetrics.height).toBe(28);
        expect(checkMetrics.radius).toBeGreaterThanOrEqual(checkMetrics.width / 2);
        expect(checkMetrics.titleX).toBeGreaterThanOrEqual(selectionLayout[width].titleX - 1);
        expect(checkMetrics.titleX).toBeLessThanOrEqual(selectionLayout[width].titleX + 1);
        expect(checkMetrics.description.right).toBeGreaterThanOrEqual(selectionLayout[width].descriptionRight - 1);
        expect(checkMetrics.description.right).toBeLessThanOrEqual(selectionLayout[width].descriptionRight + 1);
        expect(checkMetrics.description.truncated).toBe(selectionLayout[width].truncated);
        const appearance = await selectionCheckAppearance(selectionCheck);
        expect(appearance.content).toBe('""');
        expect(appearance.backgroundImage).toBe('none');
        expect(appearance.display).toBe('grid');
        expect(appearance.placeContent).toBe('center');
        expect(appearance.glyphWidth).toBeCloseTo(15.68, 1);
        expect(appearance.glyphHeight).toBeCloseTo(15.68, 1);
        expect(appearance.glyphFitsInnerCircle).toBe(true);
        expect(appearance.centeredByGrid).toBe(true);
        if (process.env.CAPTURE_SELECTION_SHOTS) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
            await page.screenshot({ path: test.info().outputPath(`agents-${width}.png`) });
        }
        await selectionCheck.locator('xpath=..').click();
        await expect(selectionCheck).not.toBeChecked();
    });

    test(`${width}px selection deduplicates Pinned; filtered Select All includes saved rows only and Delete is guarded`, async ({ page, baseURL }) => {
        const { root, writes, saves } = await openAgents(page, baseURL, width);
        await selectMode(page, root);
        await root.locator('[data-sb-list-key="pinned:agent:qa-alpha"]').click();
        await expect(root.locator('.sb-selection-title')).toHaveText('1 selected');
        await expect(root.locator('[data-sb-list-key="agent:qa-alpha"] .sb-selection-check')).toBeChecked();
        await root.locator('[data-sb-list-key="agent:qa-alpha"]').click();
        await expect(root.locator('.sb-selection-title')).toHaveText('0 selected');
        await expect(root.getByRole('button', { name: 'Delete…', exact: true })).toBeDisabled();
        await root.locator('[data-sb-list-key="agent:qa-alpha"]').click();
        await root.getByRole('button', { name: 'Edit Properties…', exact: true }).click();
        await expect(page.locator('dialog[open] #ica--bulkEdit-role')).toBeVisible();
        await page.locator('dialog[open] .popup-button-cancel').click();
        await expect(root.locator('.sb-selection-title')).toHaveText('1 selected');
        await root.getByRole('button', { name: 'Turn On', exact: true }).click();
        await expect.poll(() => saves().length).toBe(1);
        await expect(root.locator('.sb-selection-title')).toHaveText('1 selected');
        await root.locator('[data-sb-list-key="agent:qa-bravo"]').click();
        await root.getByRole('button', { name: 'Delete…', exact: true }).click();
        await expect(page.locator('dialog[open] .popup-button-ok')).toHaveText('Delete 2 Saved Agents');
        await expect(page.locator('dialog[open]')).toContainText('Delete 2 agents? This cannot be undone.');
        await page.locator('dialog[open] .popup-button-cancel').click();
        expect(writes.filter(write => write.path.endsWith('/delete'))).toHaveLength(0);
        await root.getByRole('button', { name: 'Cancel', exact: true }).click();
        await searchAgents(root, 'QA Alpha');
        await selectMode(page, root);
        await root.getByRole('button', { name: 'Select All', exact: true }).click();
        await expect(root.locator('.sb-selection-title')).toHaveText('1 selected');
        await root.getByRole('button', { name: 'Cancel', exact: true }).click();
        await searchAgents(root, 'QA ');
        await selectMode(page, root);
        await root.getByRole('button', { name: 'Select All', exact: true }).click();
        await expect(root.locator('.sb-selection-title')).toHaveText('3 selected');
        await page.keyboard.press('Escape');
        await expect(root).toHaveAttribute('data-selection-mode', 'false');
        expect(await page.evaluate(() => window.__agentsMaxDialogs)).toBeLessThanOrEqual(1);
    });

    test(`${width}px shell search shows control label, help, section and focuses Settings; Escape returns to origin`, async ({ page, baseURL }) => {
        const { root, saves } = await openAgents(page, baseURL, width);
        await page.evaluate(() => window.SillyBunnyShell.openGlobalSearch());
        await page.locator('#sb-universal-search input').fill('helper prefill');
        const result = page.getByRole('group', { name: 'Backend · Agents', exact: true }).getByRole('option').filter({ hasText: 'Helper Prefill Messages' }).first();
        await expect(result.locator('strong')).toHaveText('Helper Prefill Messages');
        await expect(result.locator('span')).toContainText('Use [system]');
        await expect(result.locator('small')).toHaveText('Backend · Agents · Settings');
        await result.click();
        await expect(root.locator('#ica--helperPrefillMessages')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(root.locator('#ica--helperPrefillMessages')).not.toBeFocused();
        await page.keyboard.press('Escape');
        await expect(root.getByRole('button', { name: 'Agents Menu', exact: true })).toBeFocused();
        expect(saves()).toHaveLength(0);
    });
}

test('keyboard reorder and Move Up/Down persist identical saved slots without materialising peers', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    const group = root.locator('.ica-agents-box').filter({ has: page.locator('[data-sb-list-key="agent:qa-bravo"]') });
    const bravo = group.locator('[data-sb-list-key="agent:qa-bravo"]');
    await bravo.locator('.ica-agent-grip').focus();
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => group.locator('.ica-agent-row').evaluateAll(rows => rows.map(row => row.dataset.agentId))).toEqual(['qa-bravo', 'qa-alpha', 'qa-charlie']);
    await expect(bravo.locator('.ica-agent-grip')).toBeFocused();
    await menu(page, bravo, 'Agent Menu');
    await expect(page.getByRole('menuitem', { name: 'Move Up', exact: true })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Move Down', exact: true })).toHaveAttribute('data-sb-reorder', 'down');
    await page.getByRole('menuitem', { name: 'Move Down', exact: true }).click();
    await expect.poll(() => group.locator('.ica-agent-row').evaluateAll(rows => rows.map(row => row.dataset.agentId))).toEqual(['qa-alpha', 'qa-bravo', 'qa-charlie']);
    await expect(page.locator('.sb-reorder-status')).toHaveText(/^Moved .+ to position 2 of 3$/);
    await expect(bravo).toBeFocused();
    const gripBox = await bravo.locator('.ica-agent-grip').boundingBox();
    const firstBox = await group.locator('.ica-agent-row').first().boundingBox();
    await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(gripBox.x + gripBox.width / 2, firstBox.y + 4, { steps: 15 });
    await page.mouse.up();
    await expect.poll(() => group.locator('.ica-agent-row').evaluateAll(rows => rows.map(row => row.dataset.agentId))).toEqual(['qa-bravo', 'qa-alpha', 'qa-charlie']);
    expect(saves().every(write => JSON.parse(write.body).id.startsWith('qa-'))).toBe(true);
    await searchAgents(root, 'QA ');
    await menu(page, bravo, 'Agent Menu');
    await expect(page.getByRole('menuitem', { name: /^Move / })).toHaveCount(0);
});

async function selectAllQaAgents(page, root) {
    await searchAgents(root, 'QA ');
    await selectMode(page, root);
    await root.getByRole('button', { name: 'Select All', exact: true }).click();
    return async label => {
        await menu(page, root, 'Selection Menu');
        await page.getByRole('menuitem', { name: label, exact: true }).click();
    };
}

/** Edit Properties with all six fields set, which makes every selected saved record eligible for the companion-output actions. */
async function editSixProperties(page, root) {
    await root.getByRole('button', { name: 'Edit Properties…', exact: true }).click();
    const fields = { role: '0', phase: 'both', promptMode: 'append', promptEnabled: 'true', ppEnabled: 'true', scan: 'true' };
    for (const [field, value] of Object.entries(fields)) await page.locator(`#ica--bulkEdit-${field}`).selectOption(value);
    await page.locator('dialog[open] .popup-button-ok').click();
}

test('bulk role changes save each changed saved record once and skip the unchanged ones', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    const overflow = await selectAllQaAgents(page, root);
    await overflow('Role: System');
    await expect(root.getByRole('button', { name: 'Selection Menu', exact: true })).toBeEnabled();
    expect(saves()).toHaveLength(0);
    await overflow('Role: User');
    await expect.poll(() => saves().length).toBe(3);
    await overflow('Role: User');
    await expect(root.getByRole('button', { name: 'Selection Menu', exact: true })).toBeEnabled();
    expect(saves()).toHaveLength(3);
});

test('Run on Companion Outputs skips saved records that are not eligible for it', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    const overflow = await selectAllQaAgents(page, root);
    await overflow('Run on Companion Outputs');
    await expect(root.getByRole('button', { name: 'Selection Menu', exact: true })).toBeEnabled();
    expect(saves()).toHaveLength(0);
});

test('six-field properties save each selected saved record once', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    await selectAllQaAgents(page, root);
    await editSixProperties(page, root);
    await expect.poll(() => saves().length).toBe(3);
    const edited = JSON.parse(saves().at(-1).body);
    expect(edited).toMatchObject({ injection: { role: 0, scan: true }, phase: 'both', postProcess: { promptTransformMode: 'append', promptTransformEnabled: true, enabled: true } });
    expect(await page.evaluate(() => window.__agentsMaxDialogs)).toBeLessThanOrEqual(1);
});

test('Run on Companion Outputs and Convert to Companion save each eligible saved record once and skip the unchanged ones', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    const overflow = await selectAllQaAgents(page, root);
    await editSixProperties(page, root);
    await expect.poll(() => saves().length).toBe(3);
    await overflow('Run on Companion Outputs');
    await expect.poll(() => saves().length).toBe(6);
    expect(JSON.parse(saves().at(-1).body).conditions.runOnCompanionOutputs).toBe(true);
    await overflow('Run on Companion Outputs');
    await expect(root.getByRole('button', { name: 'Selection Menu', exact: true })).toBeEnabled();
    expect(saves()).toHaveLength(6);
    await overflow('Convert to Companion');
    await expect.poll(() => saves().length).toBe(9);
    expect(JSON.parse(saves().at(-1).body).execution).toBe('companion');
    await overflow('Convert to Companion');
    await expect(root.getByRole('button', { name: 'Selection Menu', exact: true })).toBeEnabled();
    expect(saves()).toHaveLength(9);
});

test('saved bulk no-ops do not write; a changed role saves once and keeps canonical selection', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    const unused = root.locator('[data-sb-list-key="agent:qa-bravo"]');
    const name = await unused.getAttribute('aria-label');
    await searchAgents(root, name);
    await selectMode(page, root);
    await root.getByRole('button', { name: 'Select All', exact: true }).click();
    await root.getByRole('button', { name: 'Edit Properties…', exact: true }).click();
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect(root.getByRole('button', { name: 'Edit Properties…', exact: true })).toBeEnabled();
    await expect(toastWithText(page, 'No properties selected to change').first()).toBeAttached();
    expect(saves()).toHaveLength(0);
    await menu(page, root, 'Selection Menu');
    await page.getByRole('menuitem', { name: 'Role: User', exact: true }).click();
    await expect.poll(() => saves().length).toBe(1);
    await expect(root.locator('.sb-selection-title')).toHaveText('1 selected');
    await expect(root.locator('.ica-agent-row[data-saved="true"] .sb-selection-check')).toBeChecked();
    await menu(page, root, 'Selection Menu');
    await page.getByRole('menuitem', { name: 'Role: User', exact: true }).click();
    await expect(root.getByRole('button', { name: 'Selection Menu', exact: true })).toBeEnabled();
    expect(saves()).toHaveLength(1);
});

test('Delete names the saved count and prunes deleted selection', async ({ page, baseURL }) => {
    const { root, writes, saves } = await openAgents(page, baseURL);
    await selectMode(page, root);
    await root.locator('[data-sb-list-key="agent:qa-bravo"]').click();
    await root.getByRole('button', { name: 'Delete…', exact: true }).click();
    await expect(page.locator('dialog[open] .popup-button-ok')).toHaveText('Delete Saved Agent');
    await expect(page.locator('dialog[open]')).toContainText('Delete this agent? This cannot be undone.');
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect(root.locator('[data-sb-list-key="agent:qa-bravo"]')).toHaveCount(0);
    await expect(root.locator('.sb-selection-title')).toHaveText('0 selected');
    expect(saves()).toHaveLength(0);
    expect(writes.filter(write => write.path.endsWith('/delete'))).toHaveLength(1);
});

test('Save as Group snapshots saved rows without agent writes and cancellation keeps selection', async ({ page, baseURL }) => {
    const { root, writes, saves } = await openAgents(page, baseURL, 390);
    const unused = root.locator('[data-sb-list-key="agent:qa-bravo"]');
    const key = await unused.getAttribute('data-sb-list-key');
    await selectMode(page, root);
    await unused.click();
    const openGroup = async () => {
        await menu(page, root, 'Selection Menu');
        await page.getByRole('menuitem', { name: 'Save as Group…', exact: true }).click();
    };
    await openGroup();
    await expect(page.locator('#ica--grp-agents input:checked')).toHaveCount(1);
    await expect(page.locator('#ica--grp-agents input:checked')).toHaveValue(key);
    await page.locator('dialog[open] .popup-button-cancel').click();
    await expect(root.locator('.sb-selection-title')).toHaveText('1 selected');
    await openGroup();
    await page.locator('#ica--grp-name').fill('QA catalogue snapshot');
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect.poll(() => writes.filter(write => write.path === '/api/in-chat-agents/groups/save').length).toBe(1);
    const group = JSON.parse(writes.find(write => write.path.endsWith('/groups/save')).body);
    expect(group.customAgents).toHaveLength(1);
    expect(group.customAgents[0]).not.toHaveProperty('id');
    expect(group.customAgents[0].enabled).toBe(false);
    expect(saves()).toHaveLength(0);
    expect(await page.evaluate(() => window.__agentsMaxDialogs)).toBeLessThanOrEqual(1);
});

test('failed saved bulk save retains selection and retries without changing row identity', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    let fail = true;
    await page.context().route('**/api/in-chat-agents/save', route => fail ? route.fulfill({ status: 503, json: {} }) : route.fallback());
    const unused = root.locator('[data-sb-list-key="agent:qa-bravo"]');
    const key = await unused.getAttribute('data-sb-list-key');
    await selectMode(page, root);
    await unused.click();
    await root.getByRole('button', { name: 'Turn On', exact: true }).click();
    await expect(root.getByRole('button', { name: 'Turn On', exact: true })).toBeEnabled();
    await expect(root.locator(`[data-sb-list-key="${key}"] .sb-selection-check`)).toBeChecked();
    await expect(root.locator('.sb-selection-title')).toHaveText('1 selected');
    fail = false;
    await root.getByRole('button', { name: 'Turn On', exact: true }).click();
    await expect.poll(() => saves().length).toBe(1);
    await expect(root.locator(`[data-sb-list-key="${key}"]`)).toHaveCount(1);
    await expect(root.locator('.sb-selection-title')).toHaveText('1 selected');
});

test('new agent and new companion open a draft without a dialog or a save', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL, 1440, { withChat: true });
    for (const label of ['New Agent', 'New Companion']) {
        await menu(page, root, 'Add Agent');
        await page.getByRole('menuitem', { name: label, exact: true }).click();
        await expect(root.locator('.ica-agent-detail')).toBeVisible();
        await expect(page.locator('dialog[open]')).toHaveCount(0);
        await root.locator('.ica-agent-detail').getByRole('button', {
            name: 'Back',
            exact: true,
        }).click();
    }
    expect(saves()).toHaveLength(0);
    expect(await page.evaluate(() => window.__agentsMaxDialogs)).toBeLessThanOrEqual(1);
});

test('manual-target cancel, duplicate and pin keep catalogue boundaries', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL, 1440, { withChat: true });
    const unused = root.locator('[data-sb-list-key="agent:qa-bravo"]');
    const name = await unused.getAttribute('aria-label');
    await page.locator('#send_textarea').fill('QA composer target');
    await menu(page, unused, 'Agent Menu');
    await page.getByRole('menuitem', { name: 'Apply To…', exact: true }).click();
    await expect(page.locator('dialog[open] input[name="ica--run-target"]')).not.toHaveCount(0);
    await page.locator('dialog[open] .popup-button-cancel').click();
    expect(saves()).toHaveLength(0);
    await menu(page, unused, 'Agent Menu');
    await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
    await expect.poll(() => saves().length).toBe(1);
    expect(JSON.parse(saves()[0].body)).toMatchObject({ enabled: false, sourceTemplateId: '', name });
    await expect(unused).toHaveAttribute('data-saved', 'true');
    await menu(page, unused, 'Agent Menu');
    await page.getByRole('menuitem', { name: 'Pin to Top', exact: true }).click();
    await expect.poll(() => saves().length).toBe(2);
    expect(JSON.parse(saves()[1].body)).toMatchObject({ enabled: false, favorite: true });
    expect(await page.evaluate(() => window.__agentsMaxDialogs)).toBeLessThanOrEqual(1);
});

test('an import gets a new id and Export All holds only saved agents', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL, 1440, { withChat: true });
    await page.locator('#ica--importFile').setInputFiles({ name: 'qa-import.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ id: 'old-import-id', name: 'QA imported', prompt: 'Imported QA', enabled: false })) });
    await expect.poll(() => saves().length).toBe(1);
    const importedId = JSON.parse(saves()[0].body).id;
    expect(importedId).not.toBe('old-import-id');
    await menu(page, root);
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Export All…', exact: true }).click();
    const exported = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    expect((exported.agents ?? exported).map(agent => agent.id).sort()).toEqual(['qa-alpha', 'qa-bravo', 'qa-charlie', importedId].sort());
    expect(saves()).toHaveLength(1);
    expect(await page.evaluate(() => window.__agentsMaxDialogs)).toBeLessThanOrEqual(1);
});

test('global switch and banner preserve row state and unfiltered header totals', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    const row = root.locator('[data-sb-list-key="agent:qa-bravo"]');
    await row.getByRole('switch').click();
    await expect.poll(() => saves().length).toBe(1);
    await expect(row.getByRole('switch')).toBeChecked();
    // The header total is the sum of the row counts of the agents that are on, so it reads the row's number, never zero before a generation.
    const rowToken = row.locator('.ica-agent-token');
    await expect(rowToken).toHaveText(/^[1-9]\d*$/);
    const rowTokens = (await rowToken.textContent()).trim();
    await expect(root.locator('.sb-list-header__subtitle')).toHaveText(`1 on · ${rowTokens} tokens`);
    await searchAgents(root, 'no such QA entry');
    await expect(root.locator('.sb-list-header__subtitle')).toHaveText(`1 on · ${rowTokens} tokens`);
    await root.locator('.sb-list-header input[role="switch"]').uncheck();
    await expect(root.locator('.sb-banner')).toBeVisible();
    await expect(root.locator('.sb-banner')).toContainText('Agents are off');
    await root.locator('.sb-banner button').click();
    await expect(root.locator('.sb-banner')).toBeHidden();
    await searchAgents(root, 'QA Bravo');
    await expect(row.getByRole('switch')).toBeChecked();
    expect(saves()).toHaveLength(1);
});

test('390px coarse controls meet 44px and interim pages keep shell and in-pane Back separate', async ({ browser, baseURL }) => {
    const storageState = test.info().project.use.storageState;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce', ...(storageState ? { storageState } : {}) });
    try {
        const page = await context.newPage();
        const { root } = await openAgents(page, baseURL, 390);
        await root.getByRole('button', { name: 'Search Agents', exact: true }).click();
        await expect(root.getByRole('button', { name: 'Filter Agents', exact: true })).toBeVisible();
        const targets = root.locator('.sb-list-header__button:visible, .ica-agents-search button:visible, .ica-agent-row .ds-entity-row__button, .ica-agent-grip');
        for (const target of await targets.all()) {
            const box = await target.boundingBox();
            expect(box.width).toBeGreaterThanOrEqual(44);
            expect(box.height).toBeGreaterThanOrEqual(44);
        }
        for (const control of await root.getByRole('switch').all()) {
            const box = await control.evaluate(node => (node.closest('label') ?? node).getBoundingClientRect().toJSON());
            expect(box.width).toBeGreaterThanOrEqual(44);
            expect(box.height).toBeGreaterThanOrEqual(44);
        }
        const searchBox = root.getByRole('searchbox', { name: 'Search Agents', exact: true });
        await searchBox.fill('Bravo');
        const clearBox = await root.getByRole('button', { name: 'Clear Entry', exact: true }).boundingBox();
        expect(clearBox.width).toBeGreaterThanOrEqual(44);
        expect(clearBox.height).toBeGreaterThanOrEqual(44);
        await searchBox.fill('');
        const switchTarget = root.locator('[data-sb-list-key="agent:qa-bravo"] .ica-agent-switch-target');
        await switchTarget.click({ position: { x: 1, y: 1 } });
        await expect(switchTarget.getByRole('switch')).toBeChecked();
        await expect(page.locator('dialog[open]')).toHaveCount(0);
        for (const label of ['Settings', 'Agent Groups']) {
            await openMenuPage(page, root, label);
            const paneBack = root.getByRole('button', { name: 'Back', exact: true });
            await expect(paneBack).toBeVisible();
            const box = await paneBack.boundingBox();
            expect(box.width).toBeGreaterThanOrEqual(44);
            expect(box.height).toBeGreaterThanOrEqual(44);
            await expect(page.locator('#sb-settings-back')).toBeVisible();
            await page.locator('#sb-settings-back').click();
            await expect(page.locator('#sb-settings-page')).not.toHaveClass(/sb-settings-page--content/);
            await expect(root).toHaveAttribute('data-open', 'true');
            await page.getByRole('complementary', { name: 'Settings navigation' }).getByRole('tab', { name: 'Agents', exact: true }).click();
            await expect(paneBack).toBeVisible();
            for (const target of await root.getByRole('button', { name: 'Turn On', exact: true }).all()) {
                expect((await target.boundingBox()).height).toBeGreaterThanOrEqual(44);
            }
            await back(root);
            await expect(root.getByRole('button', { name: 'Agents Menu', exact: true })).toBeFocused();
        }
    } finally {
        await context.close();
    }
});

test('390px opening an agent while the phone shows the category list brings its page on screen', async ({ browser, baseURL }) => {
    const storageState = test.info().project.use.storageState;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce', ...(storageState ? { storageState } : {}) });
    try {
        const page = await context.newPage();
        const { root } = await openAgents(page, baseURL, 390);
        const settingsPage = page.locator('#sb-settings-page');
        await page.locator('#sb-settings-back').click();
        await expect(settingsPage).not.toHaveClass(/sb-settings-page--content/);
        await page.evaluate(async () => {
            const { openAgentDetail } = await import('/scripts/extensions/in-chat-agents/ui/agent-list.js');
            await openAgentDetail({ entry: { key: 'agent:qa-bravo' } });
        });
        await expect(settingsPage).toHaveClass(/sb-settings-page--content/);
        await expect(root.locator('.ica-agent-detail')).toBeInViewport();
    } finally {
        await context.close();
    }
});

test('saved extra copies update and restore by ID; Update keeps order while Restore resets it', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    const fixture = await page.evaluate(async () => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        const catalogue = await import('/scripts/extensions/in-chat-agents/catalogue.js');
        const templates = await (await fetch('/scripts/extensions/in-chat-agents/templates/index.json')).json();
        const template = templates.find(item => item.id === 'tpl-drift-tracker');
        const agent = catalogue.buildAgentFromTemplate(template);
        agent.id = 'qa-copy-two';
        agent.name = 'QA outdated copy';
        agent.version = 0;
        agent.prompt = 'QA changed prompt';
        agent.favorite = true;
        agent.enabled = true;
        agent.phaseLocked = true;
        agent.connectionProfile = 'qa-profile';
        agent.modelOverride = 'qa-model';
        agent.injection.order = 777;
        store.loadAgents([...store.getAgents(), { ...structuredClone(agent), id: 'qa-copy-one', name: 'QA first copy' }, agent]);
        (await import('/scripts/extensions/in-chat-agents/ui/agent-list.js')).refreshAgentsPanels();
        return { name: template.name, prompt: agent.prompt };
    });
    const copy = root.locator('[data-sb-list-key="agent:qa-copy-two"]');
    await menu(page, copy, 'Agent Menu');
    await page.getByRole('menuitem', { name: /^Update to v/ }).click();
    const updateDialog = page.locator('dialog.popup[open]').last();
    await expect(updateDialog).toHaveClass(/sb-dialog--alert/);
    await updateDialog.locator('.popup-button-cancel').click();
    expect(saves()).toHaveLength(0);
    await menu(page, copy, 'Agent Menu');
    await page.getByRole('menuitem', { name: /^Update to v/ }).click();
    await expect(page.locator('dialog.popup[open]').last()).toHaveClass(/sb-dialog--alert/);
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect.poll(() => saves().length).toBe(1);
    expect(JSON.parse(saves()[0].body)).toMatchObject({ id: 'qa-copy-two', name: fixture.name, favorite: true, enabled: true, phaseLocked: false, injection: { order: 777 }, connectionProfile: 'qa-profile', modelOverride: 'qa-model' });
    await menu(page, copy, 'Agent Menu');
    await page.getByRole('menuitem', { name: 'Restore Default…', exact: true }).click();
    await expect(page.locator('dialog[open] .popup-button-cancel')).toBeFocused();
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect.poll(() => saves().length).toBe(2);
    expect(JSON.parse(saves()[1].body).id).toBe('qa-copy-two');
    expect(JSON.parse(saves()[1].body).injection.order).not.toBe(777);
    expect(await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/agent-store.js')).getAgentById('qa-copy-one').prompt)).toBe(fixture.prompt);
    expect(await page.evaluate(() => window.__agentsMaxDialogs)).toBeLessThanOrEqual(1);
});

for (const width of [1440, 390]) {
    test(`${width}px Update All stays an Alert and scrolls a long update list`, async ({ page, baseURL }) => {
        const { root } = await openAgents(page, baseURL, width);
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.evaluate(async () => {
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const catalogue = await import('/scripts/extensions/in-chat-agents/catalogue.js');
            const templates = await (await fetch('/scripts/extensions/in-chat-agents/templates/index.json')).json();
            const template = templates.find(item => item.id === 'tpl-drift-tracker');
            const agents = Array.from({ length: 48 }, (_, index) => {
                const agent = catalogue.buildAgentFromTemplate(template);
                agent.id = `qa-outdated-${index}`;
                agent.name = `QA outdated ${index}`;
                agent.version = 0;
                return agent;
            });
            store.loadAgents(agents);
            (await import('/scripts/extensions/in-chat-agents/ui/agent-list.js')).refreshAgentsPanels();
        });
        await menu(page, root);
        await page.getByRole('menuitem', { name: /^Update All/ }).click();
        const dialog = page.locator('dialog.popup[open]').last();
        await expect(dialog).toHaveClass(/sb-dialog--alert/);
        await expect(dialog).not.toHaveClass(/sb-dialog--dialog/);
        await expect(dialog.locator('.ica--update-all-list li')).toHaveCount(48);
        await expect(dialog.locator('.popup-body')).toHaveCSS('overflow-y', 'auto');
        const updateList = dialog.locator('.ica--update-all-list');
        await expect(updateList).toHaveCSS('overflow-y', 'auto');
        await expect.poll(() => updateList.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
        await dialog.locator('.popup-button-cancel').click();
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
    });
}

test('Convert Trackers confirmation stays an Alert', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    await page.evaluate(async () => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        const tracker = store.getAgentById('qa-alpha');
        tracker.category = 'tracker';
        tracker.execution = 'inline';
        (await import('/scripts/extensions/in-chat-agents/ui/agent-list.js')).refreshAgentsPanels();
    });
    await menu(page, root);
    await page.getByRole('menuitem', { name: 'Convert Trackers to Companions…', exact: true }).click();
    const dialog = page.locator('dialog.popup[open]').last();
    await expect(dialog).toHaveClass(/sb-dialog--alert/);
    await dialog.locator('.popup-button-cancel').click();
    expect(saves()).toHaveLength(0);
});

test('template editor Save materialises once and a later saved edit retains its ID', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    await chooseAgentTemplate(page, root);
    const detail = root.locator('.ica-agent-detail');
    await detail.getByRole('textbox', {
        name: 'Name',
        exact: true,
    }).fill('QA saved catalogue draft');
    expect(saves()).toHaveLength(0);
    await detail.getByRole('button', {
        name: 'Save',
        exact: true,
    }).click();
    await expect.poll(() => saves().length).toBe(1);
    const saved = JSON.parse(saves()[0].body);
    expect(saved.sourceTemplateId).toMatch(/^tpl-/);
    expect(saved.enabled).toBe(false);
    const row = root.locator(`[data-sb-list-key="agent:${saved.id}"]`);
    await expect(row).toBeVisible();
    await row.click();
    await detail.getByRole('textbox', {
        name: 'Name',
        exact: true,
    }).fill('QA saved catalogue edited');
    await detail.getByRole('button', {
        name: 'Save',
        exact: true,
    }).click();
    await expect.poll(() => saves().length).toBe(2);
    expect(JSON.parse(saves()[1].body).id).toBe(saved.id);
    expect(await page.evaluate(() => window.__agentsMaxDialogs)).toBeLessThanOrEqual(1);
});

test('Agent Groups create, additive Turn On and menu Delete retain single-level confirmation', async ({ page, baseURL }) => {
    const { root, writes, saves } = await openAgents(page, baseURL, 390);
    await openMenuPage(page, root, 'Agent Groups');
    await root.getByRole('button', { name: 'Save Agents as Group…', exact: true }).click();
    await page.locator('#ica--grp-name').fill('QA group roundtrip');
    await page.locator('dialog[open] .popup-button-ok').click();
    const row = root.locator('.ds-row').filter({ has: page.getByText('QA group roundtrip', { exact: true }) });
    await expect(row).toBeVisible();
    expect(writes.filter(write => write.path.endsWith('/groups/save'))).toHaveLength(1);
    await row.getByRole('button', { name: 'Turn On', exact: true }).click();
    await expect.poll(() => saves().length).toBe(3);
    expect(saves().every(write => JSON.parse(write.body).enabled)).toBe(true);
    await row.getByRole('button', { name: 'Turn On', exact: true }).click();
    await expect(row.getByRole('button', { name: 'Turn On', exact: true })).toBeEnabled();
    expect(saves()).toHaveLength(3);
    await row.getByRole('button', { name: 'Group Menu', exact: true }).click();
    await expectAgentMenuIcons(page);
    await page.getByRole('menuitem', { name: 'Delete…', exact: true }).click();
    await expect(page.locator('dialog[open]')).toContainText('Delete Group?');
    await expect(page.locator('dialog[open]')).toContainText('The agents turned on from this group stay on.');
    await page.locator('dialog[open] .popup-button-cancel').click();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Group Menu', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete…', exact: true }).click();
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect(row).toHaveCount(0);
    expect(writes.filter(write => write.path.endsWith('/groups/delete'))).toHaveLength(1);
    expect(await page.evaluate(() => window.__agentsMaxDialogs)).toBeLessThanOrEqual(1);
});

test('header Update All, Fix Trackers and Convert Trackers retain safe no-candidate paths', async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    await menu(page, root);
    await expect(page.getByRole('menuitem', { name: /^Update All/ })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Fix Trackers', exact: true }).click();
    await menu(page, root);
    await page.getByRole('menuitem', { name: 'Convert Trackers to Companions…', exact: true }).click();
    expect(saves()).toHaveLength(0);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(root.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
});

/** Lets the frames and the tasks that a drop started run, so that a row that would open has opened. */
const frames = (page, count = 1) => page.evaluate(async total => {
    for (let frame = 0; frame < total; frame++) await new Promise(resolve => requestAnimationFrame(resolve));
}, count);
const afterDrop = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 300)))));

// The press is on the grip and the release is a little to the side, on the title of the row that lands under the pointer. Firefox then
// sends the click that follows the release to the common ancestor of the two, which is that row; Chromium and WebKit send none after a drop.
test('a drop reorders and saves, and opens no row, whether or not a row is open', { tag: '@engines' }, async ({ page, baseURL }) => {
    const { root, saves } = await openAgents(page, baseURL);
    const group = root.locator('.ica-agents-box').filter({ has: page.locator('[data-sb-list-key="agent:qa-bravo"]') });
    const order = () => group.locator('.ica-agent-row').evaluateAll(rows => rows.map(row => row.dataset.agentId));
    const row = name => group.locator(`[data-sb-list-key="agent:qa-${name}"]`);
    const detail = root.locator('.ica-agent-detail');
    async function dragOffGrip(from, to, at = 0.6) {
        const grip = await row(from).locator('.ica-agent-grip').boundingBox();
        const over = await row(to).boundingBox();
        await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(grip.x + grip.width / 2 + 150, over.y + over.height * at, { steps: 15 });
        await page.mouse.up();
    }

    await dragOffGrip('alpha', 'charlie');
    await expect.poll(order).toEqual(['qa-bravo', 'qa-charlie', 'qa-alpha']);
    await expect(row('alpha')).toBeFocused();
    await expect.poll(() => saves().length).toBeGreaterThan(0);
    await afterDrop(page);
    await expect(detail).toHaveCount(0);
    await expect(root.locator('.ica-agent-row.is-selected')).toHaveCount(0);
    await expect(root).toHaveAttribute('data-open', 'false');

    await row('bravo').locator('.ds-entity-row__title').click();
    await expect(detail).toBeVisible();
    await expect(detail.locator('.sb-persona-entry-name')).toHaveValue('QA Bravo');
    await expect(row('bravo')).toHaveClass(/is-selected/);

    await dragOffGrip('charlie', 'bravo', 0.3);
    await expect.poll(order).toEqual(['qa-charlie', 'qa-bravo', 'qa-alpha']);
    await afterDrop(page);
    await expect(detail.locator('.sb-persona-entry-name')).toHaveValue('QA Bravo');
    await expect(row('bravo')).toHaveClass(/is-selected/);
    await expect(group.locator('.ica-agent-row.is-selected')).toHaveCount(1);

    // A drag that ends where it began changes nothing and saves nothing, and it opens no row either.
    const writesBefore = saves().length;
    await dragOffGrip('charlie', 'charlie', 0.5);
    await afterDrop(page);
    await expect.poll(order).toEqual(['qa-charlie', 'qa-bravo', 'qa-alpha']);
    expect(saves()).toHaveLength(writesBefore);
    await expect(detail.locator('.sb-persona-entry-name')).toHaveValue('QA Bravo');
    await expect(row('bravo')).toHaveClass(/is-selected/);

    await row('alpha').locator('.ds-entity-row__title').click();
    await expect(detail.locator('.sb-persona-entry-name')).toHaveValue('QA Alpha');
});

test.describe('touch drag', () => {
    test.use({ hasTouch: true, isMobile: true });

    test('a touch drag of a grip reorders and saves, opens no row, and a tap still opens one', async ({ page, baseURL }) => {
        const { root, saves } = await openAgents(page, baseURL, 390);
        const group = root.locator('.ica-agents-box').filter({ has: page.locator('[data-sb-list-key="agent:qa-bravo"]') });
        const order = () => group.locator('.ica-agent-row').evaluateAll(rows => rows.map(row => row.dataset.agentId));
        const row = name => group.locator(`[data-sb-list-key="agent:qa-${name}"]`);
        const session = await page.context().newCDPSession(page);
        const touch = (type, x, y) => session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
        const grip = await row('alpha').locator('.ica-agent-grip').boundingBox();
        const over = await row('charlie').boundingBox();
        const x = grip.x + grip.width / 2;
        const y = grip.y + grip.height / 2;
        await touch('touchStart', x, y);
        await frames(page, 8);
        for (let step = 1; step <= 15; step++) {
            await touch('touchMove', x + step * 6, y + (over.y + over.height * 0.6 - y) * step / 15);
            await frames(page);
        }
        await touch('touchEnd', 0, 0);
        await expect.poll(order).toEqual(['qa-bravo', 'qa-charlie', 'qa-alpha']);
        await expect.poll(() => saves().length).toBeGreaterThan(0);
        await afterDrop(page);
        await expect(root.locator('.ica-agent-detail')).toHaveCount(0);
        await expect(root).toHaveAttribute('data-open', 'false');

        await row('bravo').locator('.ds-entity-row__title').tap();
        await expect(root.locator('.ica-agent-detail')).toBeVisible();
    });
});
