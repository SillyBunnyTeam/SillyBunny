import { expect, test } from '@playwright/test';
import { openEditorAgents } from '../../support/helpers/in-chat-agents-editor.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

const fields = [
    ['connectionProfile', 'connectionProfile', 'profile'],
    ['companionConnectionProfile', 'companionConnectionProfile', 'profile'],
    ['appendAgentsExecutionMode', 'appendAgentsExecutionMode', 'toggle'],
    ['patchAgentsExecutionMode', 'patchAgentsExecutionMode', 'toggle', 'parallel'],
    ['companionExecutionMode', 'companionExecutionMode', 'toggle'],
    ['companionConcurrent', 'companionConcurrentWithPostGen', 'switch'],
    ['separateRecentChats', 'separateRecentChats', 'switch'],
    ['promptTransformShowNotifications', 'promptTransformShowNotifications', 'switch'],
    ['postMainInterceptShowMessageFirst', 'postMainInterceptShowMessageFirst', 'switch'],
    ['helperPrefillMessages', 'helperPrefillMessages', 'textarea'],
    ['pathfinderSubmoduleEnabled', 'pathfinderEnabled', 'switch'],
];

async function destination(page, driver, label, id) {
    await driver.root.getByRole('button', { name: 'Agents Menu', exact: true }).click();
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    const root = driver.root.locator(`[data-agent-page="${id}"]`);
    await expect(root).toBeVisible();
    return root;
}

async function closePage(root) {
    await root.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(root).toHaveCount(0);
}

/** Changes one setting of the Settings page through its own control and returns the value that it now holds. */
async function changeSetting(page, settings, [id, key, kind, choice = 'sequential']) {
    const input = settings.locator(`#ica--${id}`);
    const previous = await input.evaluate(node => node.type === 'checkbox' ? node.checked : node.value);
    const value = kind === 'switch' ? !previous : kind === 'profile' ? 'qa-profile' : kind === 'toggle' ? choice : '[assistant] QA prefill';
    if (kind === 'switch') await input.setChecked(value);
    else if (kind === 'textarea') await input.fill(value);
    else if (kind === 'toggle') await settings.locator(`[data-sb-editor-field="${key}"]`).getByRole('radio', { name: choice === 'parallel' ? 'Parallel' : 'Sequential', exact: true }).check();
    else {
        await input.evaluate(node => node.append(new Option('QA Profile', 'qa-profile')));
        await settings.locator(`[data-sb-editor-field="${key}"] .ds-select-row__trigger`).click();
        await page.getByRole('option', { name: 'QA Profile', exact: true }).click();
    }
    return value;
}

async function refresh(page) {
    await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/ui/agent-list.js')).refreshAgentsPanels());
}

const listenerCount = page => page.evaluate(async () =>
    (await import('/scripts/events.js')).eventSource.events.in_chat_agent_companion_results_updated?.length ?? 0);

async function expectClean(page, driver) {
    expect(driver.errors).toEqual([]);
    expect(await page.evaluate(() => window.__editorMaxDialogs)).toBeLessThanOrEqual(1);
    expect(driver.writes.filter(write => /\/generate(?:[-/]|$)|\/(?:chat\/)?completions?$/.test(write.path))).toEqual([]);
    await expect(page.locator('.ica--cdash, .ica--footer, .ica--profile-help, .ica--group-card')).toHaveCount(0);
}

async function seedGroups(page) {
    await page.evaluate(async () => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        store.loadBuiltinGroups([
            { id: 'qa-one', name: 'QA one', agentTemplateIds: ['missing-template'] },
            { id: 'qa-many', name: 'QA many', agentTemplateIds: ['missing-a', 'missing-b'] },
        ]);
        store.loadCustomGroups([
            { id: 'qa-custom', name: 'QA custom', description: 'QA existing description', customAgents: [
                { name: 'QA snapshot', prompt: 'QA saved prompt', execution: 'post', enabled: false },
            ] },
            { id: 'qa-zero', name: 'QA zero' },
        ]);
    });
}

async function seedNotes(page) {
    await page.evaluate(async () => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        store.setGlobalSettings({ enabled: true });
        const app = await import('/script.js');
        app.chat.splice(0, app.chat.length, ...Array.from({ length: 25 }, (_, index) => ({
            is_user: index % 2 === 0, is_system: false, name: 'QA', mes: `Original ${index}`,
            extra: { inChatAgentCompanionResults: {
                'editor-companion': { status: 'done', agentName: 'QA first', content: '{{original}} ' + 'x'.repeat(150), tokenUsage: { inputTokens: index, outputTokens: index + 1 } },
                'qa-other': { status: 'done', agentName: 'QA second', content: 'Second note' },
            } },
        })));
        const chat = document.getElementById('chat');
        chat.replaceChildren(...app.chat.map((_message, index) => {
            const node = document.createElement('div');
            node.className = 'mes';
            node.setAttribute('mesid', index);
            node.style.minHeight = '160px';
            node.textContent = `QA ${index}`;
            return node;
        }));
    });
    await refresh(page);
}

test('Settings profile rows and Group menus toggle closed without writes', async ({ page, baseURL }, testInfo) => {
    const driver = await openEditorAgents(page, baseURL, 1440, { writes: 'real' });
    const settings = await destination(page, driver, 'Settings', 'settings');
    const trace = [];
    for (const row of await settings.locator('.ds-profile-row').all()) {
        const trigger = row.locator('.ds-select-row__trigger');
        const label = await row.locator('.ds-row-label').textContent();
        for (const [part, target] of [['button', trigger], ['row', row.locator('.ds-row-label')]]) {
            await target.click();
            await expect(trigger).toHaveAttribute('aria-expanded', 'true');
            await target.click();
            await expect.soft(trigger).toHaveAttribute('aria-expanded', 'false');
            trace.push({ label, part, secondClickExpanded: await trigger.getAttribute('aria-expanded') });
            await page.evaluate(async () => (await import('/scripts/sillybunny-editor/picker.js')).closePicker({ animate: false, restoreFocus: false }));
        }
    }
    await closePage(settings);
    await seedGroups(page);
    await refresh(page);
    const groups = await destination(page, driver, 'Agent Groups', 'groups');
    const trigger = groups.getByRole('button', { name: 'Group Menu', exact: true }).first();
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    trace.push({ label: 'Custom Group row menu', secondClickExpanded: await trigger.getAttribute('aria-expanded') });
    await testInfo.attach('pages dropdown sweep', { body: JSON.stringify(trace), contentType: 'application/json' });
    expect(driver.writes.filter(write => write.path.startsWith('/api/in-chat-agents/'))).toEqual([]);
    await expectClean(page, driver);
});

for (const width of [1440, 390]) {
    test.describe(`Agents pages ${width}`, () => {
        for (const [id, key, kind] of fields) {
            test(`the ${id} setting is searchable before mount and after reopen, with live visible focus`, async ({ page, baseURL }) => {
                const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
                await expect(driver.root.locator('[data-agent-page]')).toHaveCount(0);
                const descriptors = await page.evaluate(async () => {
                    const { getAgentsPanelSearchEntries } = await import('/scripts/extensions/in-chat-agents/ui/agent-list.js');
                    const root = document.querySelector('.ica-agents-editor').parentElement;
                    return getAgentsPanelSearchEntries({ searchRoot: root, label: 'Agents' }).map(({ element, displayText, description, dedupeKey }) => ({ element, displayText, description, dedupeKey }));
                });
                expect(descriptors).toHaveLength(11);
                expect(descriptors.every(item => item.element === null && item.displayText && item.description)).toBe(true);
                for (const phase of ['before', 'after']) {
                    await page.evaluate(() => window.SillyBunnyShell.openGlobalSearch());
                    await page.locator('#sb-universal-search input').fill(`ica--${id}`);
                    const result = page.getByRole('group', { name: 'Backend · Agents', exact: true }).getByRole('option');
                    const descriptor = descriptors.find(item => item.dedupeKey.endsWith(`:${id.startsWith('ica--') ? id : `ica--${id}`}`));
                    await expect(result).toHaveCount(1);
                    await expect(result.locator('strong')).toHaveText(descriptor.displayText);
                    await expect(result.locator('span')).toHaveText(descriptor.description);
                    await expect(result.locator('small')).toHaveText('Backend · Agents · Settings');
                    await result.click();
                    const settings = driver.root.locator('[data-agent-page="settings"]');
                    await expect(settings).toBeVisible();
                    const row = settings.locator(`[data-sb-editor-field="${key}"]`);
                    const target = kind === 'toggle' ? row.locator('input:checked')
                        : kind === 'profile' ? row.locator('.ds-select-row__trigger') : settings.locator(`#ica--${id}`);
                    await expect(target, `${phase}: ${id}`).toBeFocused();
                    await expect(target).toBeInViewport();
                    await expect(page.locator('[data-sb-settings-tab="agents"]')).toHaveAttribute('aria-selected', 'true');
                    await closePage(settings);
                }
                await page.evaluate(() => window.SillyBunnyShell.openGlobalSearch());
                await page.locator('#sb-universal-search input').fill('Editor companion');
                // The help of Companion Connection Profile also holds both words, so its row is the group's only row and shows
                // that the debounced render has landed; the agent named Editor companion is never a result.
                const agents = page.getByRole('group', { name: 'Backend · Agents', exact: true }).getByRole('option');
                await expect(agents).toHaveCount(1);
                await expect(agents.locator('strong')).toHaveText(descriptors.find(item => item.dedupeKey.endsWith(':ica--companionConnectionProfile')).displayText);
                await page.keyboard.press('Escape');
                await expectClean(page, driver);
            });
        }

        for (const [id, key, kind, choice = 'sequential'] of fields) {
            test(`the ${id} setting applies once and is saved once`, async ({ page, baseURL }) => {
                const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
                let version = 1_000_000_000_000_000;
                const savedWrites = [];
                await page.route('**/api/settings/save', async route => {
                    savedWrites.push({ ...route.request().postDataJSON(), _version: ++version });
                    await route.fulfill({ json: { result: 'ok', version } });
                });
                const settings = await destination(page, driver, 'Settings', 'settings');
                const value = await changeSetting(page, settings, [id, key, kind, choice]);
                // A debounced snapshot that start-up migrations queued can reach the route too, with the old value, so only the saves that hold the new one count.
                const savesWithValue = () => savedWrites.filter(write => write.extension_settings?.inChatAgents?.globalSettings?.[key] === value);
                await expect.poll(() => savesWithValue().length, { message: key }).toBe(1);
                await page.waitForTimeout(1100);
                expect(savesWithValue()).toHaveLength(1);
                await expectClean(page, driver);
            });
        }

        test('the Settings page is six groups with one native handler on each setting, one Expand button and the padding of a settings page', async ({ page, baseURL }) => {
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            const settings = await destination(page, driver, 'Settings', 'settings');
            await expect(settings.locator('.ds-pref-group')).toHaveCount(6);
            await expect(settings.locator('.editor_maximize')).toHaveCount(1);
            // The prefill is a text-area field with Expand in its label row, and the page pads its content as a settings page does.
            await expect(settings.locator('.ds-row-textarea:has(#ica--helperPrefillMessages) > .ds-row-textarea__label-row > .editor_maximize')).toHaveCount(1);
            await expect(settings.locator('.ica-agents-page-body')).toHaveCSS('padding-top', '24px');
            await expect(settings.locator('.ica-agents-page-body')).toHaveCSS('padding-left', '12px');
            await closePage(settings);
            await destination(page, driver, 'Settings', 'settings');
            const handlers = await settings.locator('input, select, textarea').evaluateAll(inputs => inputs.filter(node => node.id.startsWith('ica--')).map(node =>
                (window.$._data(node, 'events')?.[node.tagName === 'TEXTAREA' ? 'input' : 'change'] ?? []).filter(handler => !handler.namespace).length));
            expect(handlers).toEqual(fields.map(() => 1));
            await expect(settings.locator('.editor_maximize')).toHaveCount(1);
            await expectClean(page, driver);
        });

        test('all eleven settings survive guarded serialization and a reload', async ({ page, baseURL }) => {
            test.setTimeout(90_000);
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            let saved;
            let version = 1_000_000_000_000_000;
            const agents = await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/agent-store.js')).getAgents());
            await page.route('**/api/settings/save', async route => {
                saved = { ...route.request().postDataJSON(), _version: ++version };
                await route.fulfill({ json: { result: 'ok', version } });
            });
            const settings = await destination(page, driver, 'Settings', 'settings');
            const changes = [];
            for (const field of fields) changes.push({ id: field[0], key: field[1], value: await changeSetting(page, settings, field) });
            // Saves are debounced, so changes made one after another reach the server together.
            await expect.poll(() => changes.every(({ key, value }) => saved?.extension_settings.inChatAgents.globalSettings[key] === value)).toBe(true);
            await closePage(settings);
            // The load reads back what the page saved. The settings function of the first boot is fixed, so this boot has its own.
            await bootApp(page, {
                writes: 'real',
                settings: (settings, answer) => {
                    if (saved) {
                        for (const key of Object.keys(settings)) delete settings[key];
                        Object.assign(settings, saved);
                    }
                    answer.inChatAgents = agents;
                    answer.request_compression = { ...answer.request_compression, enabled: false };
                },
            });
            await openPage(page, 'left:agents');
            await page.locator('[data-sb-settings-tab="agents"]').evaluate(node => node.click());
            await destination(page, driver, 'Settings', 'settings');
            for (const { id, value } of changes) expect(await settings.locator(`#ica--${id}`).evaluate(node => node.type === 'checkbox' ? node.checked : node.value)).toBe(value);
            await expectClean(page, driver);
        });

        test('setting search includes label, help and location without mounting Settings', async ({ page, baseURL }) => {
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            await page.evaluate(() => window.SillyBunnyShell.openGlobalSearch());
            const search = page.locator('#sb-universal-search input');
            for (const [id] of fields) {
                await search.fill(`ica--${id}`);
                const result = page.getByRole('group', { name: 'Backend · Agents', exact: true }).getByRole('option');
                await expect(result).toHaveCount(1);
                await expect(result.locator('strong')).not.toHaveText('');
                await expect(result.locator('span')).not.toHaveText('');
                await expect(result.locator('small')).toHaveText('Backend · Agents · Settings');
            }
            await expect(driver.root.locator('[data-agent-page="settings"]')).toHaveCount(0);
            await page.keyboard.press('Escape');
            await expectClean(page, driver);
        });

        test('search cancellation leaves a dirty editor mounted and never focuses hidden Settings', async ({ page, baseURL }) => {
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            await driver.open('pre');
            await driver.name.fill('QA dirty editor');
            await page.evaluate(() => window.SillyBunnyShell.openGlobalSearch());
            await page.locator('#sb-universal-search input').fill('ica--helperPrefillMessages');
            await page.getByRole('group', { name: 'Backend · Agents', exact: true }).getByRole('option').click();
            const dialog = page.locator('dialog[open]');
            await expect(dialog).toBeVisible();
            await dialog.locator('.popup-button-cancel').click();
            await expect(driver.detail).toBeVisible();
            await expect(driver.name).toHaveValue('QA dirty editor');
            await expect(driver.root.locator('[data-agent-page="settings"]')).toHaveCount(0);
            expect(await page.locator('#ica--helperPrefillMessages').evaluate(node => document.activeElement === node)).toBe(false);
            await expectClean(page, driver);
        });

        test('Reset zero/cancel/confirm preserves Q49 identity, profile/model, scope and custom agents', async ({ page, baseURL }) => {
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            await page.evaluate(async () => {
                const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                store.loadAgents([{ ...store.getAgentById('editor-pre'), id: 'qa-custom' }]);
            });
            await refresh(page);
            const settings = await destination(page, driver, 'Settings', 'settings');
            await settings.locator('#ica--resetDefaults').click();
            await expect(page.locator('.toast-info')).toContainText('No bundled agents found to reset');
            await expect(page.locator('dialog[open]')).toHaveCount(0);
            const before = await page.evaluate(async () => {
                const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                const template = await fetch('/scripts/extensions/in-chat-agents/templates/continuity-companion.json').then(response => response.json());
                const bundled = (await import('/scripts/extensions/in-chat-agents/catalogue.js')).buildAgentFromTemplate(template);
                store.loadAgents([...store.getAgents(), { ...bundled, id: 'qa-bundled', name: 'QA changed', prompt: 'QA changed prompt', enabled: true, favorite: true, connectionProfile: 'qa-profile', modelOverride: 'qa-model' }]);
                store.setGlobalSettings({ separateRecentChats: true, scopedEnabledAgentIdsInitialized: true, enabledAgentIdsByChatType: { individual: ['qa-bundled'], group: ['qa-custom'] } });
                return { custom: store.getAgentById('qa-custom'), scopes: store.getGlobalSettings().enabledAgentIdsByChatType };
            });
            await refresh(page);
            await settings.locator('#ica--resetDefaults').click();
            const dialog = page.locator('dialog[open]');
            await expect(dialog.locator('.popup-button-cancel')).toBeFocused();
            await page.keyboard.press('Enter');
            await expect(dialog).toHaveCount(0);
            expect(driver.saves()).toHaveLength(0);
            await settings.locator('#ica--resetDefaults').click();
            await dialog.locator('.popup-button-ok').click();
            await expect.poll(() => driver.saves().length).toBe(1);
            const after = await page.evaluate(async () => {
                const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                return { agents: store.getAgents(), custom: store.getAgentById('qa-custom'), scopes: store.getGlobalSettings().enabledAgentIdsByChatType };
            });
            expect(after.custom).toEqual(before.custom);
            expect(after.scopes).toEqual(before.scopes);
            expect(after.agents).toHaveLength(2);
            expect(after.agents.find(agent => agent.id === 'qa-bundled')).toMatchObject({ id: 'qa-bundled', enabled: true, favorite: true, connectionProfile: 'qa-profile', modelOverride: 'qa-model' });
            expect(after.agents.find(agent => agent.id === 'qa-bundled').prompt).not.toBe('QA changed prompt');
            await expectClean(page, driver);
        });

        test('switching Separate Agents Between Individual and Group Chats on and back off leaves the saved lists as they were (F-113)', async ({ page, baseURL }) => {
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            const settings = await destination(page, driver, 'Settings', 'settings');
            const read = () => page.evaluate(async () => {
                const { getGlobalSettings } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                const { separateRecentChats, scopedEnabledAgentIdsInitialized, enabledAgentIdsByChatType } = getGlobalSettings();
                return structuredClone({ separateRecentChats, scopedEnabledAgentIdsInitialized, enabledAgentIdsByChatType });
            });
            const before = await read();
            expect(before.separateRecentChats).toBe(false);
            expect(before.enabledAgentIdsByChatType.individual).toEqual([]);
            const toggle = settings.locator('#ica--separateRecentChats');
            await toggle.click();
            const seeded = await read();
            expect(seeded).toMatchObject({ separateRecentChats: true, scopedEnabledAgentIdsInitialized: true });
            expect(seeded.enabledAgentIdsByChatType.individual.length).toBeGreaterThan(0);
            await toggle.click();
            expect(await read()).toEqual(before);
            await expectClean(page, driver);
        });

        test('Run All empty-state notifications and Panel route never make a model request', async ({ page, baseURL }) => {
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            await page.evaluate(async () => {
                (await import('/script.js')).chat.splice(0);
                (await import('/scripts/extensions/in-chat-agents/agent-store.js')).loadAgents([]);
            });
            await refresh(page);
            const overview = await destination(page, driver, 'Companions Overview', 'companions');
            await overview.getByRole('button', { name: 'Run All on Last Message', exact: true }).click();
            await expect(page.locator('.toast-warning')).toContainText('No message yet to run companions on');
            await page.evaluate(async () => (await import('/script.js')).chat.push({ is_user: true, is_system: false, mes: 'QA valid user message' }));
            await overview.getByRole('button', { name: 'Run All on Last Message', exact: true }).click();
            await expect(page.locator('.toast-info')).toContainText('No companion agents ran for this message');
            await overview.getByRole('button', { name: 'Open Companion Panel', exact: true }).click();
            await expect(overview).toHaveCount(0);
            await expect(page.locator('.ica--tpanel.is-open')).toBeVisible();
            await expect(page.locator('.ica--tpanel .sb-status-page[data-state="empty"]')).toBeVisible();
            await expectClean(page, driver);
        });

        for (const [id, label, groups] of [['settings', 'Settings', 6], ['companions', 'Companions Overview', 2], ['groups', 'Agent Groups', 3]]) {
            test(`repeated page/tab activation preserves the generated groups of ${label} and tears down queued results`, async ({ page, baseURL }) => {
                const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
                await seedNotes(page);
                const baseline = await listenerCount(page);
                for (let iteration = 0; iteration < 3; iteration++) {
                    const root = await destination(page, driver, label, id);
                    await expect(root.locator('.ds-pref-group')).toHaveCount(groups);
                    await expect(root.locator('.ds-pref-group-subtitle')).toHaveCount(0);
                    const before = await root.locator('.ds-row-subtitle').allTextContents();
                    // eslint-disable-next-line no-restricted-syntax -- openPage() waits for each page to settle, and this test switches away and back while the page it leaves may still be working.
                    await page.evaluate(() => window.SillyBunnyShell.openTab('left', 'connections'));
                    // eslint-disable-next-line no-restricted-syntax -- The same switch back to the page that was left.
                    await page.evaluate(() => window.SillyBunnyShell.openTab('left', 'agents'));
                    await page.locator('[data-sb-settings-tab="agents"]').evaluate(node => node.click());
                    await expect(root).toBeVisible();
                    expect(await root.locator('.ds-row-subtitle').allTextContents()).toEqual(before);
                    await expect(root.locator('.inline-drawer')).toHaveCount(0);
                    if (id === 'companions') {
                        expect(await listenerCount(page)).toBe(baseline + 1);
                        await page.evaluate(async () => (await import('/scripts/events.js')).eventSource.emit('in_chat_agent_companion_results_updated'));
                    }
                    await closePage(root);
                    expect(await listenerCount(page)).toBe(baseline);
                }
                await expectClean(page, driver);
            });
        }

        test('overview preserves note order/macros/tokens, edit origin, Conversation Mode and chat-only Jump', async ({ page, baseURL }) => {
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            await seedNotes(page);
            const baseline = await listenerCount(page);
            await page.locator('#ica_companions_wand_item').evaluate(node => node.click());
            const overview = driver.root.locator('[data-agent-page="companions"]');
            await expect(overview).toBeVisible();
            const notes = overview.locator('[data-companion-key^="note:"]');
            await expect(notes).toHaveCount(20);
            await expect(notes.nth(0)).toHaveAttribute('data-companion-key', 'note:24:editor-companion');
            await expect(notes.nth(1)).toHaveAttribute('data-companion-key', 'note:24:qa-other');
            const snippet = await notes.first().locator('.ds-row-subtitle').textContent();
            expect(snippet).toHaveLength(121);
            expect(snippet).toMatch(/^Original 24 /);
            const companion = overview.locator('[data-companion-key="companion:editor-companion"]');
            await expect(companion.locator('.ica-agents-page-tokens')).toHaveText('24 in · 25 out');
            await expect(companion.locator('.ds-row-subtitle')).toContainText('Auto · Tracker panel only · Markdown');
            await companion.click();
            await expect(driver.detail).toBeVisible();
            expect(await listenerCount(page)).toBe(baseline);
            await driver.detail.getByRole('button', { name: 'Back', exact: true }).click();
            await expect(companion).toBeFocused();
            expect(await listenerCount(page)).toBe(baseline + 1);
            await page.evaluate(() => document.getElementById('sheld').dataset.sbConversationMode = 'on');
            await expect(overview.locator('.sb-status-page')).toBeVisible();
            await expect(overview.locator('.sb-status-page')).toContainText('Companions are not available in Conversation mode');
            expect(await listenerCount(page)).toBe(baseline);
            await expect(page.locator('#ica_companions_wand_item')).toBeHidden();
            await page.evaluate(() => document.getElementById('sheld').dataset.sbConversationMode = 'off');
            await expect(companion).toBeVisible();
            expect(await listenerCount(page)).toBe(baseline + 1);
            await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/agent-store.js')).setGlobalSettings({ enabled: false }));
            await refresh(page);
            await expect(overview.locator('.ica-agents-page-notice')).toHaveText('Agents are off, so companions do not run');
            await expect(overview.getByRole('button', { name: 'Run All on Last Message', exact: true })).toBeDisabled();
            const outer = await page.evaluate(() => window.scrollY);
            await notes.first().getByRole('button', { name: 'Jump', exact: true }).click();
            await expect(overview).toHaveCount(0);
            await expect.poll(() => page.locator('#chat').evaluate(node => node.scrollTop)).toBeGreaterThan(0);
            expect(await page.evaluate(() => window.scrollY)).toBe(outer);
            expect(await listenerCount(page)).toBe(baseline);
            await expectClean(page, driver);
        });

        test('overview refresh uses newest pending/error tokens and ignores system/sentinel notes', async ({ page, baseURL }) => {
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            await seedNotes(page);
            const overview = await destination(page, driver, 'Companions Overview', 'companions');
            const companion = overview.locator('[data-companion-key="companion:editor-companion"]');
            await companion.focus();
            for (const status of ['pending', 'error']) {
                await page.evaluate(async status => {
                    const { chat } = await import('/script.js');
                    const results = chat.findLast(message => !message.is_system).extra.inChatAgentCompanionResults;
                    results['editor-companion'] = { status, content: 'Must not be a note', tokenUsage: { inputTokens: 301, outputTokens: 0 } };
                    results['qa-sentinel'] = { status: 'done', content: 'tracker-none' };
                    chat.push({ is_system: true, mes: 'system', extra: { inChatAgentCompanionResults: { 'editor-companion': { status: 'done', content: 'Invalid system note', tokenUsage: { inputTokens: 999 } } } } });
                    (await import('/scripts/events.js')).eventSource.emit('in_chat_agent_companion_results_updated');
                }, status);
                await expect(companion.locator('.ica-agents-page-tokens')).toHaveText('301 in · 0 out');
                await expect(companion).toBeFocused();
                await expect(overview).not.toContainText('Must not be a note');
                await expect(overview).not.toContainText('Invalid system note');
                await expect(overview).not.toContainText('tracker-none');
            }
            await expectClean(page, driver);
        });

        test('Groups counts/descriptions, additive snapshots and safe Delete failure retain boundaries', async ({ page, baseURL }) => {
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            await seedGroups(page);
            const groups = await destination(page, driver, 'Agent Groups', 'groups');
            const row = key => groups.locator(`[data-sb-editor-field="${key}"]`);
            for (const [key, text] of [['builtin:qa-one', '1 agent'], ['builtin:qa-many', '2 agents'], ['custom:qa-custom', 'QA existing description'], ['custom:qa-zero', '0 agents']]) {
                await expect(row(`group:${key}`).locator('.ds-row-subtitle')).toHaveText(text);
            }
            await expect(row('group:builtin:qa-one').getByRole('button', { name: 'Group Menu', exact: true })).toHaveCount(0);
            const custom = row('group:custom:qa-custom');
            const before = await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/agent-store.js')).getAgents().map(agent => agent.id));
            await custom.getByRole('button', { name: 'Turn On', exact: true }).click();
            await expect.poll(() => driver.saves().length).toBe(1);
            const after = await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/agent-store.js')).getAgents());
            expect(after.map(agent => agent.id)).toEqual(expect.arrayContaining(before));
            expect(after.find(agent => agent.name === 'QA snapshot')?.enabled).toBe(true);
            const turnOn = custom.getByRole('button', { name: 'Turn On', exact: true });
            expect(await turnOn.evaluate(node => getComputedStyle(node).whiteSpace)).toBe('nowrap');
            await custom.getByRole('button', { name: 'Group Menu', exact: true }).click();
            await page.getByRole('menuitem', { name: 'Delete…', exact: true }).click();
            const dialog = page.locator('dialog[open]');
            await expect(dialog.locator('.popup-button-cancel')).toBeFocused();
            await page.keyboard.press('Enter');
            await expect(dialog).toHaveCount(0);
            expect(driver.writes.filter(write => write.path.endsWith('/groups/delete'))).toHaveLength(0);
            await page.route('**/api/in-chat-agents/groups/delete', route => route.fulfill({ status: 500, json: { error: 'QA rejection' } }));
            await custom.getByRole('button', { name: 'Group Menu', exact: true }).click();
            await page.getByRole('menuitem', { name: 'Delete…', exact: true }).click();
            await dialog.locator('.popup-button-ok').click();
            await expect(page.locator('.toast-error')).toContainText('Your agent group “QA custom” could not be deleted');
            // The existing store mutates its cache before HTTP; A4 must not invent rollback.
            await expect(custom).toHaveCount(0);
            await expectClean(page, driver);
        });

        test('Save Agents as Group prechecks, validates and saves ID-free snapshots; Cancel cannot save', async ({ page, baseURL }) => {
            const driver = await openEditorAgents(page, baseURL, width, { writes: 'real' });
            const agentCount = await driver.root.locator('.ica-agent-row').count();
            const groups = await destination(page, driver, 'Agent Groups', 'groups');
            await groups.getByRole('button', { name: 'Save Agents as Group…', exact: true }).click();
            const dialog = page.locator('dialog[open]');
            expect(agentCount).toBeGreaterThan(0);
            await expect(dialog.locator('#ica--grp-agents input')).toHaveCount(agentCount);
            await expect(dialog.locator('#ica--grp-agents input:checked')).toHaveCount(agentCount);
            await dialog.locator('.popup-button-cancel').click();
            await expect(dialog).toHaveCount(0);
            expect(driver.writes.filter(write => write.path.endsWith('/groups/save'))).toHaveLength(0);
            await groups.getByRole('button', { name: 'Save Agents as Group…', exact: true }).click();
            await dialog.locator('.popup-button-ok').click();
            await expect(page.locator('.toast-warning')).toContainText('Please enter a group name');
            expect(driver.writes.filter(write => write.path.endsWith('/groups/save'))).toHaveLength(0);
            await groups.getByRole('button', { name: 'Save Agents as Group…', exact: true }).click();
            await dialog.locator('#ica--grp-name').fill('QA snapshot group');
            await dialog.locator('.popup-button-ok').click();
            await expect.poll(() => driver.writes.filter(write => write.path.endsWith('/groups/save')).length).toBe(1);
            const saved = driver.writes.find(write => write.path.endsWith('/groups/save')).body;
            expect(saved.agentTemplateIds).toEqual([]);
            expect(saved.customAgents).toHaveLength(agentCount);
            expect(saved.customAgents.every(agent => !Object.hasOwn(agent, 'id') && agent.enabled === false)).toBe(true);
            await expectClean(page, driver);
        });
    });
}
