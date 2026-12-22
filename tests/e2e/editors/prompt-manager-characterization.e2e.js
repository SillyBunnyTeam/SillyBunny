import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { acceptPopup } from '../../support/helpers/popup.js';
import { applyWelcomeSettings } from '../../support/helpers/welcome-dialog.js';
import { selectTheme } from '../../support/helpers/page-contrast.js';
import { expectToggleGroupForm, SELECTION_TONES } from '../../support/helpers/selection-forms.js';
import { declareSearchDismissTests } from '../../support/helpers/list-search-dismiss.js';
import { expectArrowKeysMoveBetweenRows } from '../../support/helpers/menu-keys.js';
import { expectRowMenuStartsSelection } from '../../support/helpers/row-menu-select.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';
import { waitForQuietFrames } from '../../support/helpers/quiet-frames.js';

// Characterizes Prompt Manager behaviour through what it persists (the /api/settings/save payload).
// UI interactions stay in the driver; persisted-data assertions are unchanged by the replacement UI.

test.use({ contextOptions: { reducedMotion: 'reduce' }, viewport: { width: 1920, height: 1080 } });

const BASE_URL = process.env.SILLYBUNNY_TEST_BASE_URL || 'http://127.0.0.1:4444';
const GLOBAL_ORDER_ID = 100001;
const GENERIC_ORDER_ID = 100000;
const CHARACTER_ORDER_ID = 4242;
const FIXTURE_PRESET_NAME = 'SB Characterization Fixture';
const SETTER_VARIABLE = 'sb_pm_fixture_flag';

const bundledDefault = JSON.parse(readFileSync(new URL('../../../default/content/presets/openai/Default.json', import.meta.url), 'utf8'));

const FIXTURE_PROMPTS = [
    {
        identifier: 'sbFixtureInChat',
        name: 'Fixture In-Chat',
        role: 'user',
        content: 'In-chat fixture content',
        system_prompt: false,
        marker: false,
        injection_position: 1,
        injection_depth: 2,
        injection_order: 50,
        injection_trigger: ['swipe', 'quiet'],
        forbid_overrides: false,
    },
    {
        identifier: 'sbFixtureRelative',
        name: 'Fixture Relative',
        role: 'assistant',
        content: 'Relative fixture content',
        system_prompt: false,
        marker: false,
        injection_position: 0,
        injection_depth: 4,
        injection_order: 100,
        injection_trigger: [],
        forbid_overrides: false,
    },
    {
        identifier: 'sbFixtureSetter',
        name: 'Fixture Setter',
        role: 'system',
        content: `{{setglobalvar::${SETTER_VARIABLE}::on}}`,
        system_prompt: false,
        marker: false,
        injection_position: 0,
        injection_depth: 4,
        injection_order: 100,
        injection_trigger: [],
        forbid_overrides: false,
    },
    {
        identifier: 'sbFixtureDetached',
        name: 'Fixture Detached',
        role: 'system',
        content: 'Not in any order',
        system_prompt: false,
        marker: false,
        injection_position: 0,
        injection_depth: 4,
        injection_order: 100,
        injection_trigger: [],
        forbid_overrides: false,
    },
];

/** SillyTavern-shaped CC preset: bundled Default plus user prompts, a per-character order and a generic order. */
function buildFixturePreset() {
    const preset = structuredClone(bundledDefault);
    preset.prompts.push(...structuredClone(FIXTURE_PROMPTS));

    const globalOrder = preset.prompt_order.find(entry => entry.character_id === GLOBAL_ORDER_ID);
    globalOrder.order.splice(1, 0,
        { identifier: 'sbFixtureInChat', enabled: true },
        { identifier: 'sbFixtureRelative', enabled: true },
        { identifier: 'sbFixtureSetter', enabled: true },
    );

    preset.prompt_order.push({
        character_id: CHARACTER_ORDER_ID,
        order: [
            { identifier: 'main', enabled: true },
            { identifier: 'sbFixtureRelative', enabled: false },
            { identifier: 'chatHistory', enabled: true },
        ],
    });

    return preset;
}

// ── harness ────────────────────────────────────────────────────────────────

/**
 * The settings of the fixture, by page, for the `bootApp()` call of the driver's `open()`. They read the version that the
 * saves of the page raised.
 * @type {WeakMap<import('@playwright/test').Page, (settings: Record<string, any>, answer: Record<string, any>) => void>}
 */
const fixtureSettings = new WeakMap();

/**
 * Installs the fixture and write interception. Must run before `open()` of the driver.
 * @param {import('@playwright/test').Page} page
 * @param {{ dragLocked?: boolean, autosave?: boolean, presetName?: string }} [options] `presetName` is the preset that the
 *   select shows; the prompts stay the fixture's.
 */
async function installFixture(page, { dragLocked = false, autosave = false, presetName = FIXTURE_PRESET_NAME } = {}) {
    const store = { settingsSaves: [], presetSaves: [] };
    const preset = buildFixturePreset();
    let settingsVersion = 1_000_000_000_000_000;
    fixtureSettings.set(page, (settings, answer) => {
        settings.firstRun = false;
        applyWelcomeSettings(settings);
        settings._version = settingsVersion;
        settings.power_user = { ...settings.power_user, sb_preset_autosave: autosave, prompt_manager_drag_locked: dragLocked };
        settings.extension_settings ??= {};
        settings.extension_settings.variables = { global: { [SETTER_VARIABLE]: 'on' } };
        settings.oai_settings = {
            ...settings.oai_settings,
            ...structuredClone(preset),
            chat_completion_source: 'openrouter',
            preset_settings_openai: presetName,
        };
        answer.openai_setting_names = [...answer.openai_setting_names, FIXTURE_PRESET_NAME];
        answer.openai_settings = [...answer.openai_settings, JSON.stringify(preset)];
        answer.request_compression = { ...answer.request_compression, enabled: false };
    });

    await page.route('**/api/**', async route => {
        const request = route.request();
        const url = new URL(request.url());

        if (url.pathname === '/api/settings/save') {
            const payload = request.postDataJSON();
            settingsVersion = payload._version + 1;
            store.settingsSaves.push(payload);
            return route.fulfill({ json: { result: 'ok', version: settingsVersion } });
        }

        if (url.pathname === '/api/presets/save') {
            store.presetSaves.push(request.postDataJSON());
            return route.fulfill({ json: { name: request.postDataJSON()?.name ?? '' } });
        }

        const isWriteEndpoint = /^\/api\/.*\/(save|delete|create|edit|rename|update|import|upload|restore|duplicate|write|set)(?:\/|$)/i.test(url.pathname);
        if (isWriteEndpoint || ['PUT', 'PATCH', 'DELETE'].includes(request.method())) {
            return route.fulfill({ json: {} });
        }

        // Remaining POSTs are reads (characters, chats, tokenizers, status); model status is never contacted.
        if (url.pathname.startsWith('/api/backends/chat-completions/status')) {
            return route.fulfill({ json: { error: true } });
        }

        return route.fallback();
    });

    await page.route('**/api/savesettings**', route => route.fulfill({ json: { result: 'ok' } }));
    return store;
}

/** @param {{ settingsSaves: any[] }} store */
function lastSavedOai(store) {
    return store.settingsSaves.at(-1)?.oai_settings ?? null;
}

/** @param {any} oai @param {number} characterId */
function orderFor(oai, characterId) {
    return oai?.prompt_order?.find(entry => String(entry.character_id) === String(characterId))?.order ?? null;
}

/** @param {any} oai @param {string} identifier */
function promptFor(oai, identifier) {
    return oai?.prompts?.find(prompt => prompt.identifier === identifier) ?? null;
}

/**
 * Waits for a settings save that satisfies `predicate`, then returns its oai_settings.
 * @param {{ settingsSaves: any[] }} store
 * @param {(oai: any) => boolean} predicate
 */
async function waitForSavedOai(store, predicate) {
    await expect.poll(() => {
        const oai = lastSavedOai(store);
        return Boolean(oai) && predicate(oai);
    }, { timeout: 10000 }).toBe(true);
    return structuredClone(lastSavedOai(store));
}

/** @param {import('@playwright/test').Page} page */
async function readLiveOai(page) {
    return page.evaluate(async () => {
        const { oai_settings } = await import('/scripts/openai.js');
        return structuredClone({ prompts: oai_settings.prompts, prompt_order: oai_settings.prompt_order });
    });
}

// ── owned editor UI driver ────────────────────────────────────────────────

const FORM = '#sb-prompt-form';
const ROW_SELECTOR = '.sb-prompt-order .sb-prompt-row';

/** @param {import('@playwright/test').Page} page */
function promptEditorDriver(page) {
    const row = identifier => page.locator(`${ROW_SELECTOR}[data-prompt-id="${identifier}"]`);
    const editor = page.locator('.sb-prompt-detail');
    const listAction = async label => {
        await page.getByRole('button', { name: 'Prompt List Actions', exact: true }).click();
        await page.getByRole('menuitem', { name: label, exact: true }).click();
    };
    const editorAction = async label => {
        await editor.getByRole('button', { name: 'Prompt Actions', exact: true }).click();
        await page.getByRole('menuitem', { name: label, exact: true }).click();
    };

    const confirmPopup = async () => {
        const ok = page.locator('dialog.popup[open] .popup-button-ok');
        await expect(ok).toBeVisible();
        await ok.click();
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
    };

    const driver = {
        row,
        editorAction,

        async open() {
            const hostname = new URL(BASE_URL).hostname;
            expect(['127.0.0.1', 'localhost', '[::1]']).toContain(hostname);
            // The catch-all of installFixture() answers every write, so the writes are real to bootApp(): the saves are what
            // the tests read, and the settings here end the first run and close Welcome.
            await bootApp(page, { writes: 'real', backend: 'openai', settings: fixtureSettings.get(page) });
            await openPage(page, 'left:editor');
            const panel = page.locator('[data-sb-panel="editor"]');
            await expect(panel).toHaveAttribute('aria-hidden', 'false');

            await expect(page.locator('.sb-prompt-editor')).toBeVisible();
            await expect(row('main')).toBeVisible();
        },

        /** Prompt rows in list order, excluding the inspection-only runtime Agents row. */
        async visibleOrder() {
            return page.locator(ROW_SELECTOR).evaluateAll(rows => rows
                .filter(element => element.dataset.promptId !== 'sillybunnyRuntimeAgents')
                .map(element => element.dataset.promptId));
        },

        async runtimeRowIsLast() {
            return page.locator(ROW_SELECTOR).last().evaluate(element => element.querySelector('i.fa-robot') !== null && !element.querySelector('.sb-prompt-grip'));
        },

        async capabilities(identifier) {
            const target = row(identifier);
            await target.locator('.sb-prompt-row-menu').click();
            const menu = page.getByRole('menu', { name: await target.getAttribute('aria-label'), exact: true });
            await expect(menu).toBeVisible();
            const result = {
                edit: await menu.getByRole('menuitem', { name: 'Edit', exact: true }).count() > 0,
                remove: await menu.getByRole('menuitem', { name: 'Remove From List', exact: true }).count() > 0,
                toggle: await target.getByRole('switch').isEnabled(),
            };
            await menu.getByRole('menuitem').first().focus();
            await page.keyboard.press('Escape');
            await expect(menu).toHaveCount(0);
            return result;
        },

        async isPromptEnabled(identifier) {
            return row(identifier).getByRole('switch').isChecked();
        },

        async openEditor(identifier) {
            const target = row(identifier);
            await target.locator('.sb-prompt-row-name').click();
            await expect(page.locator(`${FORM}_name`)).toBeVisible();
            await expect(page.locator('.sb-list-editor__detail--travelling')).toHaveCount(0);
        },

        async isContentEditable() {
            return page.locator(`${FORM}_prompt`).isEditable();
        },

        /** @param {{ name?: string, role?: string, content?: string, position?: number, depth?: number, order?: number, triggers?: string[], forbidOverrides?: boolean }} fields */
        async fill(fields) {
            if (fields.name !== undefined) await page.locator(`${FORM}_name`).fill(fields.name);
            if (fields.role !== undefined) {
                await editor.getByRole('button', { name: /^Role:/ }).click();
                await page.getByRole('menuitemradio', { name: fields.role[0].toUpperCase() + fields.role.slice(1), exact: true }).click();
            }
            if (fields.position !== undefined) await editor.getByRole('group', { name: 'Position', exact: true }).locator('label').filter({ hasText: fields.position === 1 ? 'In-chat' : 'Relative' }).click();
            if (fields.depth !== undefined) await editor.getByRole('spinbutton', { name: 'Depth', exact: true }).fill(String(fields.depth));
            if (fields.order !== undefined) await editor.getByRole('spinbutton', { name: 'Order', exact: true }).fill(String(fields.order));
            if (fields.content !== undefined) await page.locator(`${FORM}_prompt`).fill(fields.content);
            if (fields.forbidOverrides !== undefined) await editor.getByRole('switch', { name: 'Forbid Overrides', exact: true }).setChecked(fields.forbidOverrides);
            if (fields.triggers !== undefined) {
                await editor.getByRole('button', { name: /^Triggers:/ }).click();
                const popover = page.getByRole('dialog', { name: 'Generation Triggers', exact: true });
                for (const value of ['normal', 'continue', 'impersonate', 'swipe', 'regenerate', 'quiet']) {
                    await popover.getByRole('checkbox', { name: value[0].toUpperCase() + value.slice(1), exact: true }).setChecked(fields.triggers.includes(value));
                }
                await expect(popover.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0);
                await page.keyboard.press('Escape');
                await expect(popover).toBeHidden();
            }
        },

        async save() {
            await editor.getByRole('button', { name: 'Save', exact: true }).click();
        },

        async close() {
            await editor.getByRole('button', { name: 'Back to Prompt List', exact: true }).click();
            await expect(editor).toBeHidden();
        },

        async selectMode(mode) {
            const content = editor.locator(mode === 'preview' ? '.sb-prompt-preview' : '.sb-prompt-textarea');
            if (await content.count()) return;
            const segment = editor.locator('.sb-prompt-modes label').filter({ hasText: mode === 'preview' ? 'Preview' : 'Edit' });
            const label = mode === 'preview' ? 'Preview' : 'Edit';
            const toggle = editor.getByRole('button', { name: label, exact: true });
            if (await segment.isVisible()) await segment.click();
            else if (await toggle.isVisible()) await toggle.click();
            else {
                // On a phone the header has no Edit/Preview; the item menu carries it.
                await editor.getByRole('button', { name: 'Prompt Actions', exact: true }).click();
                await page.getByRole('menuitem', { name: label, exact: true }).click();
            }
        },

        async resetToDefault() {
            await editorAction('Reset to Default');
        },

        async rename(identifier, name) {
            await driver.openEditor(identifier);
            await driver.fill({ name });
            await driver.save();
        },

        async toggle(identifier) {
            await row(identifier).getByRole('switch').click();
        },

        async createPrompt(fields) {
            await page.getByRole('button', { name: 'Add Prompt', exact: true }).click();
            await page.getByRole('menuitem', { name: 'New Prompt', exact: true }).click();
            await expect(page.locator(`${FORM}_name`)).toBeVisible();
            await driver.fill(fields);
            await driver.save();
        },

        async insertExisting(name) {
            if (await editor.isVisible()) await driver.close();
            await page.getByRole('button', { name: `Add ${name}`, exact: true }).click();
        },

        async remove(identifier) {
            const target = row(identifier);
            await target.locator('.sb-prompt-row-menu').click();
            await page.getByRole('menuitem', { name: 'Remove From List', exact: true }).click();
        },

        async deletePrompt(name) {
            const available = page.locator('.sb-prompt-available .sb-prompt-row').filter({ has: page.locator('.sb-prompt-row-name', { hasText: name }) });
            await available.locator('.sb-prompt-row-menu').click();
            await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
            await confirmPopup();
        },

        /** Drags `identifier` so it lands directly before `targetIdentifier`. */
        async moveBefore(identifier, targetIdentifier) {
            const placeholder = page.locator('.sb-prompt-order .ui-sortable-placeholder');
            let startX;
            let startY;
            // The list can still shift (header card, token counts) after a single measurement, so a press may
            // miss the handle; re-measure and press again until jQuery UI sortable creates its placeholder.
            await expect.poll(async () => {
                if (await placeholder.count()) return true;
                await page.mouse.up();
                const sourceBox = await row(identifier).locator('.sb-prompt-grip').boundingBox();
                if (!sourceBox) return false;
                startX = sourceBox.x + sourceBox.width / 2;
                startY = sourceBox.y + sourceBox.height / 2;
                await page.mouse.move(startX, startY);
                await page.mouse.down();
                await page.mouse.move(startX, startY + 6, { steps: 2 });
                await page.mouse.move(startX, startY, { steps: 2 });
                return (await placeholder.count()) > 0;
            }, { timeout: 5000 }).toBe(true);
            const targetBox = await row(targetIdentifier).boundingBox();
            await page.mouse.move(startX, targetBox.y + targetBox.height * 0.25, { steps: 12 });
            await page.mouse.up();
        },

        async exportList() {
            const downloadPromise = page.waitForEvent('download');
            await listAction('Export Prompt List');
            const download = await downloadPromise;
            const stream = await download.createReadStream();
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            return { filename: download.suggestedFilename(), data: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
        },

        async importList(json) {
            const chooserPromise = page.waitForEvent('filechooser');
            await listAction('Import Prompt List');
            await confirmPopup();
            const chooser = await chooserPromise;
            await chooser.setFiles({ name: 'prompts.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) });
        },

        async resetOrder() {
            await listAction('Reset Order');
            await confirmPopup();
        },
    };

    return driver;
}

/** @param {import('@playwright/test').Page} page */
async function setup(page, options) {
    const store = await installFixture(page, options);
    const ui = promptEditorDriver(page);
    await ui.open();
    const baseline = await readLiveOai(page);
    return { store, ui, baseline };
}

// ── behaviour ──────────────────────────────────────────────────────────────

test.describe('Prompt Manager characterization', () => {
    test('loads the ST-shaped fixture preset in the global order', async ({ page }) => {
        const { ui, baseline } = await setup(page);

        const expectedVisible = orderFor(baseline, GLOBAL_ORDER_ID).map(entry => entry.identifier);
        expect(await ui.visibleOrder()).toEqual(expectedVisible);
        expect(await ui.runtimeRowIsLast()).toBe(true);
        expect(expectedVisible).toContain('sbFixtureInChat');
        expect(expectedVisible).not.toContain('sbFixtureDetached');
        expect(await ui.isPromptEnabled('enhanceDefinitions')).toBe(false);
        expect(orderFor(baseline, CHARACTER_ORDER_ID)).toHaveLength(3);
    });

    test('row permissions follow prompt type', async ({ page }) => {
        const { ui } = await setup(page);

        expect(await ui.capabilities('sbFixtureRelative')).toEqual({ edit: true, remove: true, toggle: true });
        expect(await ui.capabilities('main')).toEqual({ edit: true, remove: false, toggle: true });
        expect(await ui.capabilities('charDescription')).toEqual({ edit: true, remove: false, toggle: true });
        expect(await ui.capabilities('chatHistory')).toEqual({ edit: false, remove: false, toggle: true });

        await ui.openEditor('charDescription');
        expect(await ui.isContentEditable()).toBe(false);
        await ui.close();
        await ui.openEditor('sbFixtureRelative');
        expect(await ui.isContentEditable()).toBe(true);
    });

    test('saving an edit writes every field of that prompt and nothing else', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);

        await ui.openEditor('sbFixtureRelative');
        await ui.fill({ role: 'user', position: 1, depth: 7, order: 250, triggers: ['continue', 'impersonate'], content: 'Edited relative content' });
        await ui.save();

        const saved = await waitForSavedOai(store, oai => promptFor(oai, 'sbFixtureRelative')?.content === 'Edited relative content');
        expect(promptFor(saved, 'sbFixtureRelative')).toEqual({
            ...promptFor(baseline, 'sbFixtureRelative'),
            role: 'user',
            content: 'Edited relative content',
            injection_position: 1,
            injection_depth: 7,
            injection_order: 250,
            injection_trigger: ['continue', 'impersonate'],
            forbid_overrides: false,
        });

        const others = prompts => prompts.filter(prompt => prompt.identifier !== 'sbFixtureRelative');
        expect(others(saved.prompts)).toEqual(others(baseline.prompts));
        expect(saved.prompt_order).toEqual(baseline.prompt_order);
        await expect(page.locator('.sb-prompt-detail')).toBeVisible();
        await ui.close();
        await ui.openEditor('sbFixtureRelative');
        await expect(page.locator(`${FORM}_prompt`)).toHaveValue('Edited relative content');
        await expect(page.getByRole('button', { name: /^Role:/ })).toHaveText('User');
    });

    test('saving the main prompt syncs its quick-edit alias and forbid_overrides', async ({ page }) => {
        const { store, ui } = await setup(page);

        await ui.openEditor('main');
        await ui.fill({ content: 'Edited main content', forbidOverrides: true });
        await ui.save();

        const saved = await waitForSavedOai(store, oai => promptFor(oai, 'main')?.content === 'Edited main content');
        expect(promptFor(saved, 'main')).toMatchObject({ content: 'Edited main content', forbid_overrides: true, system_prompt: true });
        await expect(page.locator('#main_prompt_quick_edit_textarea')).toHaveValue('Edited main content');
        await ui.close();
        await ui.openEditor('main');
        await expect(page.getByRole('switch', { name: 'Forbid Overrides', exact: true })).toBeChecked();
    });

    test('expanded editor writes back to the draft and survives save and reopen', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);
        await ui.openEditor('sbFixtureRelative');
        const textarea = page.locator(`${FORM}_prompt`);
        const expand = page.locator('.sb-prompt-label-row > .editor_maximize');
        await expect(expand).toHaveAttribute('data-for', 'sb-prompt-form_prompt');
        await expect(expand.locator('.fa-solid.fa-maximize')).toHaveCount(1);
        await expand.click();
        const popup = page.locator('dialog.popup[open]');
        await expect(popup.locator('.maximized_textarea')).toHaveValue('Relative fixture content');
        await popup.locator('.maximized_textarea').fill('Expanded prompt content');
        await acceptPopup(popup);
        await expect(textarea).toHaveValue('Expanded prompt content');
        await expect(expand).toBeFocused();
        await expect(page.locator('.sb-prompt-dirty')).toBeVisible();
        expect(promptFor(await readLiveOai(page), 'sbFixtureRelative').content).toBe('Relative fixture content');
        await ui.selectMode('preview');
        await expect(expand).toHaveCount(0);
        await ui.selectMode('edit');
        await ui.save();
        await waitForSavedOai(store, oai => promptFor(oai, 'sbFixtureRelative')?.content === 'Expanded prompt content');
        await ui.close();
        await ui.openEditor('sbFixtureRelative');
        await expect(textarea).toHaveValue('Expanded prompt content');
        await ui.fill({ content: promptFor(baseline, 'sbFixtureRelative').content });
        await ui.save();
        await waitForSavedOai(store, oai => promptFor(oai, 'sbFixtureRelative')?.content === 'Relative fixture content');
    });

    test('the header follows the shared editor order: item menu, count and Expand replace the inline buttons and the footer', async ({ page }) => {
        const { ui } = await setup(page);
        const editor = page.locator('.sb-prompt-detail');
        await ui.openEditor('sbFixtureRelative');
        await page.locator(`${FORM}_prompt`).fill('Changed for the header');
        await expect(editor.locator('.sb-prompt-dirty')).toBeVisible();
        await expect(editor.locator('.sb-prompt-tokens')).toHaveText(/^\d+ Tokens$/);
        const order = ['.sb-prompt-back', '.sb-prompt-title', '.sb-prompt-dirty', '.sb-prompt-tokens', '.sb-prompt-modes', '.sb-prompt-more', '.sb-prompt-cancel', '.sb-prompt-save'];
        const lefts = await Promise.all(order.map(async selector => (await editor.locator(selector).boundingBox()).x));
        expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
        await expect(editor.getByRole('button', { name: 'Inspect', exact: true })).toHaveCount(0);
        await expect(editor.locator('.sb-prompt-token-footer')).toHaveCount(0);
        await expect(editor.locator('.sb-prompt-label-row > .editor_maximize')).toHaveCount(1);
        await editor.getByRole('button', { name: 'Prompt Actions', exact: true }).click();
        await expect(page.getByRole('menuitem')).toHaveText(['Inspect', 'Send to Agents', 'Remove From List', 'Delete']);
    });

    for (const { tone, theme } of SELECTION_TONES) {
        test(`the Edit / Preview and Position toggles are trays with a raised selected toggle in the ${tone} tone`, async ({ page }) => {
            const { ui } = await setup(page);
            const editor = page.locator('.sb-prompt-detail');
            await ui.openEditor('sbFixtureRelative');
            await selectTheme(page, theme);
            await expect(page.locator('html')).toHaveAttribute('data-sb-surface-tone', tone);
            for (const group of [editor.locator('.sb-prompt-modes'), editor.getByRole('group', { name: 'Position', exact: true })]) {
                await expect(group).toBeVisible();
                await expect(group).toHaveClass(/sb-segmented-control--compact/);
                await expectToggleGroupForm(page, group, { tone, floor: 32 });
            }
            await page.emulateMedia({ contrast: 'more' });
            await expectToggleGroupForm(page, editor.getByRole('group', { name: 'Position', exact: true }), { tone, floor: 32, more: true });
        });
    }

    test('reset to default fills the form and only persists on save', async ({ page }) => {
        const { store, ui } = await setup(page);
        // Reset restores the built-in default, which differs from the bundled preset's text.
        const builtInMain = await page.evaluate(async () => (await import('/scripts/openai.js')).promptManager.configuration.defaultPrompts.main);

        await ui.openEditor('main');
        await ui.fill({ name: 'Custom Main', content: 'Custom main content' });
        await ui.save();
        await waitForSavedOai(store, oai => promptFor(oai, 'main')?.name === 'Custom Main');

        const savesBeforeReset = store.settingsSaves.length;
        await ui.resetToDefault();
        await expect(page.locator(`${FORM}_name`)).toHaveValue('Main Prompt');
        await expect(page.locator(`${FORM}_prompt`)).toHaveValue(builtInMain);
        expect(store.settingsSaves.length).toBe(savesBeforeReset);

        await ui.save();
        const saved = await waitForSavedOai(store, oai => promptFor(oai, 'main')?.name === 'Main Prompt');
        expect(promptFor(saved, 'main')).toMatchObject({ name: 'Main Prompt', content: builtInMain, forbid_overrides: false });
    });

    test('rename keeps identifier, position and enabled state', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);

        await ui.rename('sbFixtureInChat', 'Renamed In-Chat');

        const saved = await waitForSavedOai(store, oai => promptFor(oai, 'sbFixtureInChat')?.name === 'Renamed In-Chat');
        expect(promptFor(saved, 'sbFixtureInChat')).toEqual({ ...promptFor(baseline, 'sbFixtureInChat'), name: 'Renamed In-Chat' });
        expect(saved.prompt_order).toEqual(baseline.prompt_order);
        await expect(ui.row('sbFixtureInChat')).toContainText('Renamed In-Chat');
    });

    test('a new prompt persists on save, and Insert adds it disabled at the top of the order', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);

        await ui.createPrompt({ name: 'Fixture New', role: 'assistant', content: 'New prompt content' });
        const created = await waitForSavedOai(store, oai => oai.prompts.some(prompt => prompt.name === 'Fixture New'));
        const newPrompt = created.prompts.find(prompt => prompt.name === 'Fixture New');
        expect(newPrompt).toMatchObject({ role: 'assistant', content: 'New prompt content', system_prompt: false, marker: false });
        expect(newPrompt.identifier).toMatch(/^[0-9a-f-]{36}$/);
        expect(created.prompt_order).toEqual(baseline.prompt_order);

        await ui.insertExisting('Fixture New');
        const inserted = await waitForSavedOai(store, oai => orderFor(oai, GLOBAL_ORDER_ID)[0]?.identifier === newPrompt.identifier);
        expect(orderFor(inserted, GLOBAL_ORDER_ID)).toEqual([
            { identifier: newPrompt.identifier, enabled: false },
            ...orderFor(baseline, GLOBAL_ORDER_ID),
        ]);
    });

    test('toggle flips only that order entry and clears variables the prompt sets', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);
        const expectFlipped = (oai, identifier) => orderFor(oai, GLOBAL_ORDER_ID).map(entry =>
            entry.identifier === identifier ? { ...entry, enabled: !entry.enabled } : entry);

        await ui.toggle('sbFixtureInChat');
        const toggledOff = await waitForSavedOai(store, oai => orderFor(oai, GLOBAL_ORDER_ID).find(entry => entry.identifier === 'sbFixtureInChat')?.enabled === false);
        expect(orderFor(toggledOff, GLOBAL_ORDER_ID)).toEqual(expectFlipped(baseline, 'sbFixtureInChat'));
        expect(toggledOff.prompts).toEqual(baseline.prompts);
        await expect.poll(() => ui.isPromptEnabled('sbFixtureInChat')).toBe(false);

        await ui.toggle('sbFixtureSetter');
        await expect.poll(() => store.settingsSaves.at(-1)?.extension_settings?.variables?.global?.[SETTER_VARIABLE]).toBeUndefined();

        await ui.toggle('sbFixtureInChat');
        await waitForSavedOai(store, oai => orderFor(oai, GLOBAL_ORDER_ID).find(entry => entry.identifier === 'sbFixtureInChat')?.enabled === true);
    });

    test('reordering rewrites only the active order and keeps enabled flags', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);
        const before = orderFor(baseline, GLOBAL_ORDER_ID);

        await ui.moveBefore('sbFixtureRelative', 'main');

        const moved = before.find(entry => entry.identifier === 'sbFixtureRelative');
        const expected = [moved, ...before.filter(entry => entry !== moved)];
        const saved = await waitForSavedOai(store, oai => orderFor(oai, GLOBAL_ORDER_ID)[0]?.identifier === 'sbFixtureRelative');
        expect(orderFor(saved, GLOBAL_ORDER_ID)).toEqual(expected);
        expect(orderFor(saved, CHARACTER_ORDER_ID)).toEqual(orderFor(baseline, CHARACTER_ORDER_ID));
        expect(orderFor(saved, GENERIC_ORDER_ID)).toEqual(orderFor(baseline, GENERIC_ORDER_ID));
        expect(saved.prompts).toEqual(baseline.prompts);
        expect(await ui.visibleOrder()).toEqual(expected.map(entry => entry.identifier));
    });

    test('the row menu takes its move items from the shared helper, saves the same order and announces the move', async ({ page }) => {
        const { store, ui } = await setup(page);
        const order = await ui.visibleOrder();

        await ui.row(order[0]).locator('.sb-prompt-row-menu').click();
        await expect(page.getByRole('menuitem', { name: 'Move Up', exact: true })).toHaveCount(0);
        await expect(page.getByRole('menuitem', { name: 'Move to Top', exact: true })).toHaveCount(0);
        await expect(page.getByRole('menuitem', { name: 'Move to Bottom', exact: true })).toHaveAttribute('data-sb-reorder', 'bottom');
        await page.getByRole('menuitem', { name: 'Move Down', exact: true }).click();

        await waitForSavedOai(store, oai => orderFor(oai, GLOBAL_ORDER_ID)[0]?.identifier === order[1]);
        await expect.poll(() => ui.visibleOrder()).toEqual([order[1], order[0], ...order.slice(2)]);
        await expect(ui.row(order[0])).toBeFocused();
        await expect(page.locator('[aria-live="polite"]').filter({ hasText: /^Moved .+ to position 2 of \d+$/ })).toHaveCount(1);

        await page.getByRole('button', { name: 'Search Prompts', exact: true }).click();
        await page.getByRole('searchbox', { name: 'Search Prompts', exact: true }).fill('Fixture');
        // The list filters a moment after the last key, so the menu opens on the filtered list only once a row that does not match is gone.
        await expect(ui.row('main')).toHaveCount(0);
        await ui.row('sbFixtureRelative').locator('.sb-prompt-row-menu').click();
        await expect(page.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
        await expect(page.getByRole('menuitem', { name: /^Move / })).toHaveCount(0);
    });

    test('remove detaches from the order but keeps the definition', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);

        await ui.remove('sbFixtureRelative');

        const saved = await waitForSavedOai(store, oai => !orderFor(oai, GLOBAL_ORDER_ID).some(entry => entry.identifier === 'sbFixtureRelative'));
        expect(orderFor(saved, GLOBAL_ORDER_ID)).toEqual(orderFor(baseline, GLOBAL_ORDER_ID).filter(entry => entry.identifier !== 'sbFixtureRelative'));
        expect(saved.prompts).toEqual(baseline.prompts);
        expect(orderFor(saved, CHARACTER_ORDER_ID)).toEqual(orderFor(baseline, CHARACTER_ORDER_ID));
        await expect(ui.row('sbFixtureRelative')).toHaveCount(0);
    });

    test('delete removes the definition after confirmation', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);

        await ui.deletePrompt('Fixture Detached');

        const saved = await waitForSavedOai(store, oai => !promptFor(oai, 'sbFixtureDetached'));
        expect(saved.prompts).toEqual(baseline.prompts.filter(prompt => prompt.identifier !== 'sbFixtureDetached'));
        expect(saved.prompt_order).toEqual(baseline.prompt_order);
    });

    test('list export and import round-trip prompts and the global order', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);
        const userPrompts = baseline.prompts.filter(prompt => prompt.system_prompt === false && prompt.marker === false);

        const { filename, data: exported } = await ui.exportList();
        expect(filename).toMatch(/^st-prompts-\d{2}_\d{2}_\d{4}\.json$/);
        expect(exported).toEqual({
            version: 1,
            type: 'full',
            data: { prompts: userPrompts, prompt_order: orderFor(baseline, GLOBAL_ORDER_ID) },
        });

        await ui.rename('sbFixtureInChat', 'Changed Before Import');
        await waitForSavedOai(store, oai => promptFor(oai, 'sbFixtureInChat')?.name === 'Changed Before Import');
        await ui.close();
        await ui.toggle('sbFixtureRelative');
        await waitForSavedOai(store, oai => orderFor(oai, GLOBAL_ORDER_ID).find(entry => entry.identifier === 'sbFixtureRelative')?.enabled === false);

        await ui.importList(exported);

        const saved = await waitForSavedOai(store, oai =>
            promptFor(oai, 'sbFixtureInChat')?.name === 'Fixture In-Chat'
            && orderFor(oai, GLOBAL_ORDER_ID).find(entry => entry.identifier === 'sbFixtureRelative')?.enabled === true);
        const byId = prompts => Object.fromEntries(prompts.map(prompt => [prompt.identifier, prompt]));
        expect(byId(saved.prompts)).toEqual(byId(baseline.prompts));
        expect(saved.prompt_order).toEqual(baseline.prompt_order);
    });

    test('order edits touch only the global slot and reset restores the selected preset order', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);
        const presetOrder = orderFor(buildFixturePreset(), GLOBAL_ORDER_ID);
        expect(orderFor(baseline, GLOBAL_ORDER_ID)).toEqual(presetOrder);

        await ui.remove('sbFixtureInChat');
        await ui.toggle('jailbreak');
        await waitForSavedOai(store, oai =>
            !orderFor(oai, GLOBAL_ORDER_ID).some(entry => entry.identifier === 'sbFixtureInChat')
            && orderFor(oai, GLOBAL_ORDER_ID).find(entry => entry.identifier === 'jailbreak')?.enabled === false);

        await ui.resetOrder();

        const saved = await waitForSavedOai(store, oai => orderFor(oai, GLOBAL_ORDER_ID).some(entry => entry.identifier === 'sbFixtureInChat'));
        expect(orderFor(saved, GLOBAL_ORDER_ID)).toEqual(presetOrder);
        expect(orderFor(saved, CHARACTER_ORDER_ID)).toEqual(orderFor(baseline, CHARACTER_ORDER_ID));
        expect(orderFor(saved, GENERIC_ORDER_ID)).toEqual(orderFor(baseline, GENERIC_ORDER_ID));
        expect(saved.prompts).toEqual(baseline.prompts);

        const orderEntryKeys = saved.prompt_order.flatMap(entry => entry.order.flatMap(item => Object.keys(item)));
        expect(new Set(orderEntryKeys)).toEqual(new Set(['identifier', 'enabled']));
        expect(new Set(saved.prompt_order.flatMap(Object.keys))).toEqual(new Set(['character_id', 'order']));
    });

    test('character order toggles, reorders, exports, imports and resets without touching other slots', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);
        await page.evaluate(async () => {
            const { promptManager } = await import('/scripts/openai.js');
            promptManager.configuration.promptOrder.strategy = 'character';
            promptManager.activeCharacter = { id: 4242, name: 'Fixture Character' };
            promptManager.render(false);
        });
        await expect.poll(() => ui.visibleOrder()).toEqual(['main', 'sbFixtureRelative', 'chatHistory']);
        await ui.toggle('sbFixtureRelative');
        await waitForSavedOai(store, oai => orderFor(oai, CHARACTER_ORDER_ID).find(entry => entry.identifier === 'sbFixtureRelative')?.enabled === true);
        await ui.row('sbFixtureRelative').focus();
        await page.keyboard.press('Alt+ArrowUp');
        const reordered = await waitForSavedOai(store, oai => orderFor(oai, CHARACTER_ORDER_ID)[0]?.identifier === 'sbFixtureRelative');
        expect(orderFor(reordered, CHARACTER_ORDER_ID)).toEqual([
            { identifier: 'sbFixtureRelative', enabled: true },
            { identifier: 'main', enabled: true },
            { identifier: 'chatHistory', enabled: true },
        ]);
        expect(orderFor(reordered, GLOBAL_ORDER_ID)).toEqual(orderFor(baseline, GLOBAL_ORDER_ID));
        expect(orderFor(reordered, GENERIC_ORDER_ID)).toEqual(orderFor(baseline, GENERIC_ORDER_ID));
        const downloadPromise = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Prompt List Actions', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Export Character Prompts', exact: true }).click();
        const download = await downloadPromise;
        const stream = await download.createReadStream();
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        const exported = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        expect(exported).toEqual({ version: 1, type: 'character', data: { prompts: [promptFor(baseline, 'sbFixtureRelative')], prompt_order: orderFor(reordered, CHARACTER_ORDER_ID) } });
        await ui.resetOrder();
        const reset = await waitForSavedOai(store, oai => orderFor(oai, CHARACTER_ORDER_ID)[0]?.identifier === 'main');
        expect(orderFor(reset, CHARACTER_ORDER_ID)).toEqual(orderFor(baseline, CHARACTER_ORDER_ID));
        await ui.importList(exported);
        const imported = await waitForSavedOai(store, oai => orderFor(oai, CHARACTER_ORDER_ID)[0]?.identifier === 'sbFixtureRelative');
        expect(imported.prompt_order).toEqual(reordered.prompt_order);
        expect(imported.prompts).toEqual(baseline.prompts);
    });

    test('dirty leave Cancel retains the draft and Discard does not mutate the prompt', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);
        await ui.openEditor('sbFixtureRelative');
        await ui.fill({ content: 'Unsaved local draft' });
        const saves = store.settingsSaves.length;
        await page.getByRole('button', { name: 'Back to Prompt List', exact: true }).click();
        await page.locator('dialog.popup[open] .popup-button-cancel').click();
        await expect(page.locator(`${FORM}_prompt`)).toHaveValue('Unsaved local draft');
        expect((await readLiveOai(page)).prompts).toEqual(baseline.prompts);
        await page.getByRole('button', { name: 'Back to Prompt List', exact: true }).click();
        await page.locator('dialog.popup[open]').getByRole('button', { name: 'Discard', exact: true }).click();
        await expect(page.locator('.sb-prompt-detail')).toBeHidden();
        for (const saved of store.settingsSaves.slice(saves)) {
            expect(saved.oai_settings.prompts).toEqual(baseline.prompts);
            expect(saved.oai_settings.prompt_order).toEqual(baseline.prompt_order);
        }
        expect((await readLiveOai(page)).prompts).toEqual(baseline.prompts);
    });

    test('header Cancel is disabled until dirty and reverts the draft without saving', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);
        await ui.openEditor('sbFixtureRelative');
        const editor = page.locator('.sb-prompt-detail');
        const cancel = editor.getByRole('button', { name: 'Cancel', exact: true });
        const save = editor.getByRole('button', { name: 'Save', exact: true });
        const original = await page.locator(`${FORM}_prompt`).inputValue();
        await expect(cancel).toBeDisabled();
        await expect(save).toBeDisabled();

        await ui.fill({ content: 'Unsaved local draft' });
        const saves = store.settingsSaves.length;
        await expect(cancel).toBeEnabled();
        await cancel.click();

        await expect(page.locator(`${FORM}_prompt`)).toHaveValue(original);
        await expect(editor).toBeVisible();
        await expect(cancel).toBeDisabled();
        await expect(save).toBeDisabled();
        await expect(editor.locator('.sb-prompt-dirty')).toBeHidden();
        expect(store.settingsSaves.length).toBe(saves);
        expect((await readLiveOai(page)).prompts).toEqual(baseline.prompts);
    });

    test('Add from available clears search and scrolls only the list scroller', async ({ page }) => {
        await setup(page);
        await page.getByRole('button', { name: 'Search Prompts', exact: true }).click();
        await page.getByRole('searchbox', { name: 'Search Prompts', exact: true }).fill('Fixture Detached');
        const scroller = page.locator('[data-sb-panel="editor"] .sb-shell-panel-scroller');
        const before = await scroller.evaluate(node => node.scrollTop);
        await page.getByRole('button', { name: 'Add Prompt', exact: true }).click();
        await page.getByRole('menuitem', { name: /^Add From Available \(\d+\)$/ }).click();
        await expect(page.getByRole('searchbox', { name: 'Search Prompts', exact: true })).toHaveValue('');
        await expect.poll(() => scroller.evaluate(node => node.scrollTop)).toBe(before);
        const body = page.locator('.sb-prompt-list-body');
        await expect.poll(() => body.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
        await body.evaluate(node => node.scrollTo({ top: node.scrollHeight, behavior: 'instant' }));
        expect(await body.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
        await body.evaluate(node => node.scrollTo({ top: 0, behavior: 'instant' }));
        await expect.poll(() => body.evaluate(node => node.scrollTop)).toBe(0);
    });

    test('utility prompt edits and restores use the existing setting handlers', async ({ page }) => {
        const { store, baseline, ui } = await setup(page);
        const row = page.locator('[data-prompt-id="scenario_format_textarea"]');
        await row.locator('.sb-prompt-row-name').click();
        await page.locator(`${FORM}_prompt`).fill('Changed utility content');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await waitForSavedOai(store, oai => oai.scenario_format === 'Changed utility content');
        await ui.editorAction('Restore Default');
        await waitForSavedOai(store, oai => oai.scenario_format === '{{scenario}}');
        expect((await readLiveOai(page)).prompts).toEqual(baseline.prompts);
        expect((await readLiveOai(page)).prompt_order).toEqual(baseline.prompt_order);
    });

    test('desktop list-only default opens an inline split editor and Back deselects the row', async ({ page }) => {
        const { ui } = await setup(page);
        const root = page.locator('.sb-prompt-editor');
        const list = page.locator('.sb-prompt-list');
        const editor = page.locator('.sb-prompt-detail');
        await expect(list).toBeVisible();
        await expect(editor).toBeHidden();
        await ui.openEditor('main');
        await expect(root).toHaveAttribute('data-collapsed', 'false');
        await expect(ui.row('main')).toHaveClass(/is-selected/);
        const listBox = await list.boundingBox();
        const editorBox = await editor.boundingBox();
        expect(editorBox.width).toBeGreaterThan(listBox.width);
        expect(editorBox.x).toBeGreaterThanOrEqual(listBox.x + listBox.width);
        expect(await editor.evaluate(node => node.parentElement.classList.contains('sb-prompt-editor'))).toBe(true);
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
        await ui.close();
        await expect(ui.row('main')).not.toHaveClass(/is-selected/);
        await expect(ui.row('main')).toBeFocused();
        await expect(list).toBeVisible();
    });

    test('shared list-editor shell owns the split, divider resize and focus handoff', async ({ page }) => {
        const { ui } = await setup(page);
        const root = page.locator('.sb-prompt-editor');
        await expect(root).toHaveClass(/\bsb-list-editor\b/);
        await expect(page.locator('#deferred-editor-shell-css')).toHaveAttribute('data-loaded', 'true');
        await ui.openEditor('main');
        await expect(page.locator('.sb-prompt-title')).toBeFocused();
        const divider = page.getByRole('separator', { name: 'Resize prompt sidebar', exact: true });
        await expect(divider).toBeVisible();
        const list = page.locator('.sb-prompt-list');
        const before = Number(await divider.getAttribute('aria-valuenow'));
        await divider.focus();
        await page.keyboard.press('ArrowRight');
        await expect(divider).toHaveAttribute('aria-valuenow', String(Math.min(420, before + 10)));
        // The default width is a share of the frame, so the stored width is not a whole number: the divider reads it rounded.
        expect(Math.round(await page.evaluate(() => Number(localStorage.getItem('sb-pm-list-width'))))).toBe(Math.min(420, before + 10));
        await expect.poll(async () => Math.round((await list.boundingBox()).width)).toBe(Math.min(420, before + 10));
        await page.locator(`${FORM}_prompt`).focus();
        await page.keyboard.press('Escape');
        await expect(root).toHaveAttribute('data-open', 'false');
        await expect(ui.row('main')).toBeFocused();
    });

    test('shared list rows and search: arrow navigation, Ctrl+F, type-to-search and result announcements', async ({ page }) => {
        const { ui } = await setup(page);
        const order = await ui.visibleOrder();
        await ui.row(order[0]).focus();
        await page.keyboard.press('ArrowDown');
        await expect(ui.row(order[1])).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(ui.row(order[0])).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.locator('.sb-prompt-editor')).toHaveAttribute('data-open', 'true');
        await page.keyboard.press('Escape');
        await expect(page.locator('.sb-prompt-editor')).toHaveAttribute('data-open', 'false');

        const searchButton = page.getByRole('button', { name: 'Search Prompts', exact: true });
        const search = page.getByRole('searchbox', { name: 'Search Prompts', exact: true });
        await ui.row('main').focus();
        await page.keyboard.press('ControlOrMeta+f');
        await expect(search).toBeFocused();
        await expect(searchButton).toHaveAttribute('aria-expanded', 'true');
        await expect(page.locator('#sb-universal-search')).not.toHaveClass(/\bis-open\b/);
        await search.fill('Fixture Relative');
        await expect(ui.row('sbFixtureRelative')).toBeVisible();
        await expect(ui.row('main')).toHaveCount(0);
        await expect(page.locator('.sb-prompt-editor > .sb-list-editor__status')).toHaveText(/^1 of \d+ results$/);
        await search.fill('zz-no-such-prompt');
        await expect(page.locator('.sb-prompt-editor > .sb-list-editor__status')).toHaveText('No results');
        await page.keyboard.press('Escape');
        await expect(search).toBeHidden();
        await expect(searchButton).toBeFocused();
        await expect(searchButton).toHaveAttribute('aria-expanded', 'false');
        await expect(ui.row('main')).toBeVisible();

        await ui.row('main').focus();
        await page.keyboard.type('Fix');
        await expect(search).toBeFocused();
        await expect(search).toHaveValue('Fix');
        await expect(ui.row('main')).toHaveCount(0);
    });

    test('clearing a search restores the list scroll position after the unfiltered render', async ({ page }) => {
        await setup(page);
        const body = page.locator('.sb-prompt-list-body');
        const saved = await body.evaluate(node => {
            node.scrollTo({ top: node.scrollHeight, behavior: 'instant' });
            return node.scrollTop;
        });
        expect(saved).toBeGreaterThan(0);
        await page.getByRole('button', { name: 'Search Prompts', exact: true }).click();
        const search = page.getByRole('searchbox', { name: 'Search Prompts', exact: true });
        await search.fill('Fixture Relative');
        await expect.poll(() => body.evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
        await search.fill('');
        await expect.poll(() => body.evaluate(node => Math.round(node.scrollTop))).toBe(Math.round(saved));
    });

    test('dirty leave Save persists the draft and closes the editor', async ({ page }) => {
        const { store, ui } = await setup(page);
        await ui.openEditor('sbFixtureRelative');
        await ui.fill({ content: 'Saved through the leave guard' });
        await page.getByRole('button', { name: 'Back to Prompt List', exact: true }).click();
        await acceptPopup(page.locator('dialog.popup[open]'));
        await waitForSavedOai(store, oai => promptFor(oai, 'sbFixtureRelative')?.content === 'Saved through the leave guard');
        await expect(page.locator('.sb-prompt-editor')).toHaveAttribute('data-open', 'false');
        await expect(ui.row('sbFixtureRelative')).toBeFocused();
    });

    test('position controls reveal depth, order and six generation triggers', async ({ page }) => {
        const { ui } = await setup(page);
        await ui.openEditor('sbFixtureRelative');
        await expect(page.getByRole('spinbutton', { name: 'Depth', exact: true })).toHaveCount(0);
        await ui.fill({ position: 1 });
        await expect(page.getByRole('spinbutton', { name: 'Depth', exact: true })).toBeVisible();
        await expect(page.getByRole('spinbutton', { name: 'Order', exact: true })).toBeVisible();
        await page.getByRole('button', { name: /^Triggers:/ }).click();
        const triggers = page.getByRole('dialog', { name: 'Generation Triggers', exact: true });
        // Six items make a pick-several list long enough for Select All, which comes first.
        await expect(triggers.getByRole('checkbox')).toHaveCount(7);
        await expect(triggers.getByRole('checkbox').first()).toHaveAccessibleName('Select All');
        const selectAll = triggers.getByRole('checkbox', { name: 'Select All', exact: true });
        const others = triggers.locator('input[type="checkbox"]:not([data-sb-select-all])');
        await selectAll.check();
        await expect(others.evaluateAll(inputs => inputs.map(input => input.checked))).resolves.toEqual(Array(6).fill(true));
        await expect(page.getByRole('button', { name: /^Triggers:/ })).toContainText('Normal, Continue, Impersonate, Swipe, Regenerate, Quiet');
        await triggers.getByRole('checkbox', { name: 'Quiet', exact: true }).uncheck();
        await expect.poll(() => selectAll.evaluate(input => ({ checked: input.checked, mixed: input.indeterminate }))).toEqual({ checked: false, mixed: true });
        await selectAll.check();
        await selectAll.uncheck();
        await expect(others.evaluateAll(inputs => inputs.map(input => input.checked))).resolves.toEqual(Array(6).fill(false));
        await expect(page.getByRole('button', { name: /^Triggers:/ })).toContainText('All Triggers');
    });

    test('the arrow keys, Home and End move between the generation triggers, and Escape returns the focus to Triggers', async ({ page }) => {
        const { ui } = await setup(page);
        await ui.openEditor('sbFixtureRelative');
        await ui.fill({ position: 1 });
        const opener = page.getByRole('button', { name: /^Triggers:/ });
        await opener.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('dialog', { name: 'Generation Triggers', exact: true })).toBeVisible();
        await expectArrowKeysMoveBetweenRows(page, { node: '.sb-prompt-triggers', rows: 'input[type="checkbox"]' });
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog', { name: 'Generation Triggers', exact: true })).toBeHidden();
        await expect(opener).toBeFocused();
    });

    test('Preview renders macros from the draft instead of the edit form', async ({ page }) => {
        const { ui, baseline } = await setup(page);
        await ui.openEditor('sbFixtureRelative');
        await ui.fill({ content: 'Before{{newline}}After' });
        await page.getByRole('group', { name: 'Edit / Preview', exact: true }).getByRole('radio', { name: 'Preview', exact: true }).check();
        await expect(page.locator('.sb-prompt-preview')).toHaveText('Before\nAfter');
        await expect(page.locator('.sb-prompt-textarea')).toHaveCount(0);
        expect((await readLiveOai(page)).prompts).toEqual(baseline.prompts);
        await page.getByRole('group', { name: 'Edit / Preview', exact: true }).getByRole('radio', { name: 'Edit', exact: true }).check();
        await expect(page.locator(`${FORM}_prompt`)).toHaveValue('Before{{newline}}After');
    });

    test('Inspect shows assembled messages and token breakdown without the edit form', async ({ page }) => {
        const { ui } = await setup(page);
        const count = await page.evaluate(async () => {
            const { Message, MessageCollection, promptManager } = await import('/scripts/openai.js');
            const message = await Message.createAsync('system', 'SillyBunny inspection fixture', 'main');
            promptManager.setMessages(new MessageCollection('inspection-fixture', message));
            return message.getTokens();
        });
        await ui.openEditor('main');
        await ui.editorAction('Inspect');
        const message = page.locator('.sb-prompt-inspect-message');
        await expect(message.locator('summary')).toContainText(`system · ${count} tokens`);
        await message.locator('summary').click();
        await expect(message.locator('pre')).toHaveText('SillyBunny inspection fixture');
        await expect(page.locator('.sb-prompt-textarea, .sb-prompt-detail > .sb-prompt-properties')).toHaveCount(0);
    });

    test('the owned editor ignores the legacy drag lock and disables reorder only for search', async ({ page }) => {
        const { store, ui } = await setup(page, { dragLocked: true });
        await page.getByRole('button', { name: 'Prompt List Actions', exact: true }).click();
        await expect(page.getByRole('menuitem', { name: /^(Lock|Unlock) prompt order$/ })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(ui.row('sbFixtureRelative').locator('.sb-prompt-grip')).toHaveAttribute('aria-disabled', 'false');
        await ui.moveBefore('sbFixtureRelative', 'main');
        await waitForSavedOai(store, oai => orderFor(oai, GLOBAL_ORDER_ID)[0]?.identifier === 'sbFixtureRelative');
        expect(store.settingsSaves.at(-1).power_user.prompt_manager_drag_locked).toBe(true);
        await page.getByRole('button', { name: 'Search Prompts', exact: true }).click();
        const search = page.getByRole('searchbox', { name: 'Search Prompts', exact: true });
        await search.fill('Fixture');
        await expect(ui.row('sbFixtureRelative').locator('.sb-prompt-grip')).toHaveAttribute('aria-disabled', 'true');
        const before = await ui.visibleOrder();
        await ui.row('sbFixtureRelative').focus();
        await page.keyboard.press('Alt+ArrowDown');
        expect(await ui.visibleOrder()).toEqual(before);
        await search.fill('');
        await expect(ui.row('sbFixtureRelative').locator('.sb-prompt-grip')).toHaveAttribute('aria-disabled', 'false');
    });

    test('a sort other than the prompt order changes only what the list shows, locks reordering and is saved with the account', async ({ page }) => {
        const { store, ui, baseline } = await setup(page);
        const storedOrder = await ui.visibleOrder();
        const names = () => page.locator(`${ROW_SELECTOR}:not([data-prompt-id="sillybunnyRuntimeAgents"]) .sb-prompt-row-name`).allTextContents();
        const chooseSort = async label => {
            await page.locator('.sb-prompt-list-header .sb-prompt-sort-button').click();
            await page.getByRole('menuitemradio', { name: label, exact: true }).click();
        };
        const sortable = () => page.evaluate(() => window.$('.sb-prompt-order .sb-prompt-box').sortable('option', 'disabled'));
        await expect(page.getByRole('button', { name: 'Sort', exact: true })).toHaveAttribute('aria-pressed', 'false');
        expect(await sortable()).toBe(false);

        const orderHeading = page.locator('.sb-prompt-order > h3');
        await expect(orderHeading).toHaveText('Prompt Order');
        await chooseSort('Title A-Z');
        await expect(orderHeading).toHaveText('Main Prompts');
        const byName = (left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
        const shown = await names();
        expect(shown).toEqual([...shown].sort(byName));
        expect(await ui.visibleOrder()).not.toEqual(storedOrder);
        expect([...await ui.visibleOrder()].sort()).toEqual([...storedOrder].sort());
        expect(await page.locator(ROW_SELECTOR).last().evaluate(row => row.dataset.promptId)).toBe('sillybunnyRuntimeAgents');
        await expect(page.getByRole('button', { name: 'Sort', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByRole('button', { name: 'Search Prompts', exact: true })).toHaveAttribute('aria-pressed', 'false');
        await expect(ui.row('sbFixtureRelative').locator('.sb-prompt-grip')).toHaveAttribute('aria-disabled', 'true');
        expect(await sortable()).toBe(true);
        await ui.row('sbFixtureRelative').locator('.sb-prompt-row-menu').click();
        await expect(page.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
        await expect(page.getByRole('menuitem', { name: /^Move /u })).toHaveCount(0);
        await page.keyboard.press('Escape');
        const before = await ui.visibleOrder();
        await ui.row('sbFixtureRelative').focus();
        await page.keyboard.press('Alt+ArrowDown');
        expect(await ui.visibleOrder()).toEqual(before);

        await expect.poll(() => store.settingsSaves.at(-1)?.accountStorage?.PromptList_SortOrder).toBe('name-asc');
        expect((await readLiveOai(page)).prompt_order).toEqual(baseline.prompt_order);
        expect(store.settingsSaves.every(save => JSON.stringify(orderFor(save.oai_settings, GLOBAL_ORDER_ID)) === JSON.stringify(orderFor(baseline, GLOBAL_ORDER_ID)))).toBe(true);

        await expect(page.locator('.sb-prompt-search-field')).toBeHidden();
        await chooseSort('Tokens ↘');
        await expect.poll(async () => {
            const counts = await page.locator(`${ROW_SELECTOR} .sb-prompt-token`).allTextContents();
            const numeric = counts.map(Number).filter(Number.isFinite);
            return numeric.length > 0 && numeric.every((count, index) => index === 0 || numeric[index - 1] >= count);
        }).toBe(true);

        await chooseSort('Prompt Order');
        await expect(orderHeading).toHaveText('Prompt Order');
        expect(await ui.visibleOrder()).toEqual(storedOrder);
        await expect(page.getByRole('button', { name: 'Sort', exact: true })).toHaveAttribute('aria-pressed', 'false');
        await expect(ui.row('sbFixtureRelative').locator('.sb-prompt-grip')).toHaveAttribute('aria-disabled', 'false');
        expect(await sortable()).toBe(false);
        await ui.row('sbFixtureRelative').locator('.sb-prompt-row-menu').click();
        await expect(page.getByRole('menuitem', { name: 'Move Down', exact: true })).toBeVisible();
    });

    declareSearchDismissTests({
        label: 'the search bar',
        focusable: true,
        setup: async ({ page }) => {
            await setup(page);
            const field = page.locator('.sb-prompt-search-field');
            return {
                page,
                reveal: () => page.getByRole('button', { name: 'Search Prompts', exact: true }).click(),
                field,
                input: page.getByRole('searchbox', { name: 'Search Prompts', exact: true }),
                sort: page.locator('.sb-prompt-sort-button'),
                chooseSort: () => page.getByRole('menuitemradio', { name: 'Title Z-A', exact: true }).click(),
                outside: page.locator('.sb-prompt-list-header'),
                focusable: page.getByRole('button', { name: 'Prompt List Actions', exact: true }),
            };
        },
    });

    test('runtime Agents align with prompt columns without interactive placeholders', async ({ page }) => {
        const { ui } = await setup(page);
        for (const prepare of [async () => {}, () => ui.openEditor('main')]) {
            await prepare();
            const geometry = await page.locator('.sb-prompt-order').evaluate(node => {
                const measure = id => {
                    const row = node.querySelector(`[data-prompt-id="${id}"]`);
                    const icon = row.querySelector(':scope > .ds-entity-row__avatar > i').getBoundingClientRect();
                    const name = row.querySelector('.sb-prompt-row-name').getBoundingClientRect();
                    const token = row.querySelector('.sb-prompt-token').getBoundingClientRect();
                    const rect = row.getBoundingClientRect();
                    return { iconLeft: icon.left, nameLeft: name.left, tokenRight: token.right, iconCenter: icon.top + icon.height / 2, rowCenter: rect.top + rect.height / 2 };
                };
                return { main: measure('main'), agents: measure('sillybunnyRuntimeAgents') };
            });
            expect(Math.abs(geometry.agents.iconLeft - geometry.main.iconLeft)).toBeLessThanOrEqual(1);
            expect(Math.abs(geometry.agents.nameLeft - geometry.main.nameLeft)).toBeLessThanOrEqual(1);
            expect(Math.abs(geometry.agents.tokenRight - geometry.main.tokenRight)).toBeLessThanOrEqual(1);
            expect(Math.abs(geometry.agents.iconCenter - geometry.agents.rowCenter)).toBeLessThanOrEqual(1);
            await expect(ui.row('sillybunnyRuntimeAgents').locator('button, input, [role="button"]')).toHaveCount(0);
        }
    });

    test('a search that matches nothing shows the No Results status page; one match leaves no empty group heading', async ({ page }) => {
        await setup(page);
        await page.getByRole('button', { name: 'Search Prompts', exact: true }).click();
        const search = page.getByRole('searchbox', { name: 'Search Prompts', exact: true });
        const body = page.locator('.sb-prompt-list-body');
        await search.fill('Fixture Relative');
        await expect(body.locator('.sb-prompt-row')).toHaveCount(1);
        await expect(body.locator('.sb-prompt-section:not([hidden]) > h3')).toHaveText(['Prompt Order']);
        // While a search is on, the count replaces the presets and the backend in the line.
        await expect(page.locator('.sb-prompt-list-header .sb-prompt-context--counts')).toHaveText(/^1 of \d+ results$/);
        await expect(page.locator('.sb-prompt-list-header .sb-prompt-context:not(.sb-prompt-context--counts):visible')).toHaveCount(0);
        await search.fill('zz-no-such-prompt');
        await expect(body.locator('.sb-prompt-section:not([hidden])')).toHaveCount(0);
        const status = body.locator(':scope > .sb-status-page');
        await expect(status).toBeVisible();
        await expect(status.locator('.sb-status-page__title')).toHaveText('No Results Found');
        await expect(page.locator('.sb-prompt-list-header .sb-prompt-context--counts')).toHaveText('No results');
        await search.fill('');
        await expect(status).toHaveCount(0);
        await expect(body.locator('.sb-prompt-section:not([hidden]) > h3').first()).toHaveText('Prompt Order');
    });

    test('the secondary click, the Menu key and Shift+F10 on a prompt open its menu, whose Select item starts selection with that prompt at 1440px', async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        const { ui } = await setup(page);
        await expectRowMenuStartsSelection(page, { row: ui.row('sbFixtureRelative'), root: page.locator('.sb-prompt-editor') });
        await expect(page.locator('.sb-selection-title')).toHaveText('1 selected');
    });

    test('selection mode turns prompts off and on and removes them from the list', async ({ page }) => {
        const { store, ui } = await setup(page);
        await ui.row('sbFixtureRelative').locator('.sb-prompt-switch-target input').check();
        await page.getByRole('button', { name: 'Prompt List Actions', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Select', exact: true }).click();
        const editor = page.locator('.sb-prompt-editor');
        await expect(editor).toHaveAttribute('data-selection-mode', 'true');
        await expect(page.locator('.sb-prompt-list-header')).toBeHidden();
        // The Agents row and the utility prompts take no bulk action.
        await expect(ui.row('sillybunnyRuntimeAgents').locator('.sb-selection-check')).toHaveCount(0);
        await expect(page.locator('.sb-prompt-row[data-prompt-bulk="false"] .sb-selection-check')).toHaveCount(0);
        await ui.row('sbFixtureRelative').click();
        await expect(page.locator('.sb-selection-title')).toHaveText('1 selected');
        await page.getByRole('button', { name: 'Turn Off', exact: true }).click();
        await expect.poll(() => ui.row('sbFixtureRelative').locator('input.sb-switch').isChecked()).toBe(false);
        await page.getByRole('button', { name: 'Turn On', exact: true }).click();
        await expect.poll(() => ui.row('sbFixtureRelative').locator('input.sb-switch').isChecked()).toBe(true);
        await page.getByRole('button', { name: 'Remove From List', exact: true }).click();
        await waitForSavedOai(store, oai => !orderFor(oai, GLOBAL_ORDER_ID).some(entry => entry.identifier === 'sbFixtureRelative'));
        await expect(ui.row('sbFixtureRelative')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(editor).toHaveAttribute('data-selection-mode', 'false');
        await expect(page.locator('.sb-prompt-list-header')).toBeVisible();
    });

    test('Role is a menu of radio items and Triggers a popover with check rows and no Done button', async ({ page }) => {
        const { ui } = await setup(page);
        await ui.openEditor('sbFixtureRelative');
        const editor = page.locator('.sb-prompt-detail');
        await editor.getByRole('button', { name: /^Role:/ }).click();
        const menu = page.getByRole('menu', { name: 'Role', exact: true });
        await expect(menu.getByRole('menuitemradio')).toHaveText(['System', 'User', 'Assistant']);
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await editor.getByRole('button', { name: /^Triggers:/ }).click();
        const popover = page.getByRole('dialog', { name: 'Generation Triggers', exact: true });
        // The six triggers and the Select All row above them.
        await expect(popover.getByRole('checkbox')).toHaveCount(7);
        await expect(popover.getByRole('button')).toHaveCount(0);
        await popover.getByRole('checkbox', { name: 'Swipe', exact: true }).check();
        await expect(editor.getByRole('button', { name: /^Triggers:/ })).toContainText('Swipe');
        await page.keyboard.press('Escape');
        await expect(popover).toBeHidden();
    });

    test('Edit and Preview are as tall as the other header controls, and the header is the shared one', async ({ page }) => {
        const { ui } = await setup(page);
        await ui.openEditor('sbFixtureRelative');
        const header = page.locator('.sb-prompt-detail > .sb-editor-header');
        await expect(header).toHaveCount(1);
        const heights = await header.evaluate(node => {
            const height = selector => Math.round(node.querySelector(selector).getBoundingClientRect().height);
            return { modes: height('.sb-prompt-modes'), back: height('.sb-prompt-back'), more: height('.sb-prompt-more'), save: height('.sb-prompt-save') };
        });
        expect(heights.modes).toBe(heights.back);
        expect(heights.more).toBe(heights.back);
        expect(heights.save).toBe(heights.back);
    });

    test('saving introduces no oai_settings, settings or preset keys', async ({ page }) => {
        const { store, ui } = await setup(page);
        const beforeKeys = await page.evaluate(async () => {
            const { oai_settings } = await import('/scripts/openai.js');
            await (await import('/script.js')).saveSettings();
            return Object.keys(oai_settings).sort();
        });
        const beforeSettings = structuredClone(store.settingsSaves.at(-1));
        await ui.openEditor('sbFixtureRelative');
        await ui.fill({ content: 'Schema-preserving save' });
        await ui.save();
        const saved = await waitForSavedOai(store, oai => promptFor(oai, 'sbFixtureRelative')?.content === 'Schema-preserving save');
        expect(Object.keys(saved).sort()).toEqual(beforeKeys);
        const after = store.settingsSaves.at(-1);
        expect(Object.keys(after).sort()).toEqual(Object.keys(beforeSettings).sort());
        expect(Object.keys(after.power_user).sort()).toEqual(Object.keys(beforeSettings.power_user).sort());
        expect(Object.keys(promptFor(saved, 'sbFixtureRelative')).sort()).toEqual(Object.keys(promptFor(beforeSettings.oai_settings, 'sbFixtureRelative')).sort());
        const exported = await ui.exportList();
        expect(Object.keys(exported.data).sort()).toEqual(['data', 'type', 'version']);
        expect(Object.keys(exported.data.data).sort()).toEqual(['prompt_order', 'prompts']);
        expect(store.presetSaves).toHaveLength(0);
    });
});

test.describe('Prompt editor mobile interaction', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test('the secondary click on a prompt opens its menu, whose Select item starts selection with that prompt at 390px', async ({ page }) => {
        await installFixture(page);
        const ui = promptEditorDriver(page);
        await ui.open();
        await expectRowMenuStartsSelection(page, { row: ui.row('sbFixtureRelative'), root: page.locator('.sb-prompt-editor') });
        await expect(page.locator('.sb-selection-title')).toHaveText('1 selected');
    });

    // Moving a focused node blurs it, and each engine decides where the focus lands next; the sheet must keep it on its heading in WebKit and Firefox too.
    inEngines(() => {
        test('the property sheet opens with the focus on its heading, and Tab then reaches its first control', async ({ page }) => {
            await installFixture(page);
            const ui = promptEditorDriver(page);
            await ui.open();
            await ui.openEditor('sbFixtureInChat');
            await page.locator('.sb-prompt-detail').getByRole('button', { name: /^Prompt Properties:/ }).click();
            const sheet = page.getByRole('dialog', { name: 'Prompt Properties', exact: true });
            await expect(sheet.locator('h2.sb-dialog__title')).toBeFocused();
            await page.keyboard.press('Tab');
            expect(await sheet.evaluate(dialog => dialog.contains(document.activeElement) && document.activeElement !== dialog.querySelector('h2'))).toBe(true);
        });
    });

    test('property sheet saves role and injection settings and returns to a scrollable list', async ({ page }) => {
        const store = await installFixture(page);
        const ui = promptEditorDriver(page);
        await ui.open();
        await ui.openEditor('sbFixtureInChat');
        const editor = page.locator('.sb-prompt-detail');
        await expect(page.locator('.sb-prompt-owned > .sb-backend-section-header')).toHaveCount(0);
        await editor.getByRole('button', { name: 'Prompt Properties: User · In-chat @ 2 · Swipe, Quiet', exact: true }).click();
        const sheet = page.getByRole('dialog', { name: 'Prompt Properties', exact: true });
        await sheet.getByRole('button', { name: /^Role:/ }).click();
        await page.getByRole('menuitemradio', { name: 'Assistant', exact: true }).click();
        await sheet.getByRole('spinbutton', { name: 'Depth', exact: true }).fill('6');
        await sheet.getByRole('button', { name: 'Close Prompt Properties', exact: true }).click();
        await expect(sheet).toBeHidden();
        await ui.save();
        const saved = await waitForSavedOai(store, oai => promptFor(oai, 'sbFixtureInChat')?.injection_depth === 6);
        expect(promptFor(saved, 'sbFixtureInChat')).toMatchObject({ role: 'assistant', injection_position: 1 });
        await ui.close();
        await expect(page.locator('.sb-prompt-list-header')).toBeVisible();
        const row = ui.row('sbFixtureInChat');
        await row.focus();
        await page.keyboard.press('Alt+ArrowUp');
        await waitForSavedOai(store, oai => orderFor(oai, GLOBAL_ORDER_ID)[0]?.identifier === 'sbFixtureInChat');
        const body = page.locator('.sb-prompt-list-body');
        await body.evaluate(node => node.scrollTo({ top: node.scrollHeight, behavior: 'instant' }));
        expect(await body.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    });

    test('row titles wrap instead of being cut, and the property sheet keeps its controls inside the gutter at full size', async ({ page }) => {
        await installFixture(page);
        const ui = promptEditorDriver(page);
        await ui.open();
        const names = await page.locator(`${ROW_SELECTOR} .sb-prompt-row-name`).evaluateAll(nodes => nodes.map(node => ({
            text: node.textContent, wraps: getComputedStyle(node).whiteSpace === 'normal', cut: node.scrollWidth > node.clientWidth + 1,
        })));
        expect(names.length).toBeGreaterThan(5);
        for (const name of names) expect(name, name.text).toMatchObject({ wraps: true, cut: false });

        await ui.openEditor('main');
        await page.locator('.sb-prompt-detail').getByRole('button', { name: /^Prompt Properties:/ }).click();
        const sheet = page.getByRole('dialog', { name: 'Prompt Properties', exact: true });
        await expect(sheet.getByRole('switch', { name: 'Forbid Overrides', exact: true })).toBeVisible();
        const geometry = await sheet.evaluate(node => {
            const frame = node.getBoundingClientRect();
            const read = element => {
                const box = element.getBoundingClientRect();
                return { left: box.left - frame.left, right: frame.right - box.right, width: box.width, height: box.height };
            };
            return {
                rows: [...node.querySelectorAll('.sb-prompt-property')].map(read),
                switchBox: read(node.querySelector('input.sb-switch')),
            };
        });
        for (const row of geometry.rows) {
            expect(row.left).toBeGreaterThanOrEqual(8);
            expect(row.right).toBeGreaterThanOrEqual(8);
        }
        expect(geometry.switchBox.width).toBeGreaterThan(geometry.switchBox.height);
        await sheet.getByRole('button', { name: /^Role:/ }).click();
        const menu = page.getByRole('menu', { name: 'Role', exact: true });
        await expect(menu).toBeVisible();
        await expect(page.locator('.sb-action-sheet:not([hidden])')).toHaveCount(1);
        for (const item of await menu.getByRole('menuitemradio').all()) expect((await item.boundingBox()).height).toBeGreaterThanOrEqual(44);
        await page.keyboard.press('Escape');
        await sheet.getByRole('button', { name: /^Triggers:/ }).click();
        const triggers = page.getByRole('dialog', { name: 'Generation Triggers', exact: true });
        await expect(triggers).toBeVisible();
        for (const row of await triggers.locator('label').all()) expect((await row.boundingBox()).height).toBeGreaterThanOrEqual(44);
    });

    test('the arrow keys, Home and End move between the generation triggers of the sheet', async ({ page }) => {
        await installFixture(page);
        const ui = promptEditorDriver(page);
        await ui.open();
        await ui.openEditor('main');
        await page.locator('.sb-prompt-detail').getByRole('button', { name: /^Prompt Properties:/ }).click();
        const sheet = page.getByRole('dialog', { name: 'Prompt Properties', exact: true });
        const opener = sheet.getByRole('button', { name: /^Triggers:/ });
        await opener.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('dialog', { name: 'Generation Triggers', exact: true })).toBeVisible();
        await expectArrowKeysMoveBetweenRows(page, { node: '.sb-prompt-triggers', rows: 'input[type="checkbox"]' });
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog', { name: 'Generation Triggers', exact: true })).toBeHidden();
        await expect(opener).toBeFocused();
    });

    for (const mode of ['edit', 'preview']) {
        test(`mobile list-only default pushes ${mode} and Back restores the list`, async ({ page }) => {
            const store = await installFixture(page);
            const ui = promptEditorDriver(page);
            await ui.open();
            const root = page.locator('.sb-prompt-editor');
            const list = page.locator('.sb-prompt-list');
            const editor = page.locator('.sb-prompt-detail');
            await expect(root).toHaveAttribute('data-collapsed', 'true');
            await expect(editor).toBeHidden();
            await expect(list).toBeVisible();
            await ui.openEditor('main');
            await expect(root).toHaveAttribute('data-open', 'true');
            expect(await list.evaluate(node => node.inert)).toBe(true);
            const geometry = await editor.boundingBox();
            expect(geometry.width).toBeGreaterThan(300);
            await ui.selectMode(mode);
            await expect(editor.locator(mode === 'preview' ? '.sb-prompt-preview' : '.sb-prompt-textarea')).toBeVisible();
            await ui.close();
            await expect(root).toHaveAttribute('data-open', 'false');
            expect(await list.evaluate(node => node.inert)).toBe(false);
            await expect(ui.row('main')).toBeFocused();
            await expect(ui.row('main')).not.toHaveClass(/is-selected/);
            for (const saved of store.settingsSaves) expect(saved.oai_settings.prompts).toEqual(buildFixturePreset().prompts);
        });
    }
});

// A fit that counts only the buttons on screen, which it folds itself, reverses the pass before, so Sort and Presets would blink at every
// list sync. A bundled preset with autosave off shows both state badges; the fixture's own preset with autosave on shows none.
for (const { width, touch, presetName, autosave, badges } of [
    { width: 500, touch: false, presetName: 'Default', autosave: false, badges: ['Read-only', 'Autosave off'] },
    { width: 390, touch: true, presetName: FIXTURE_PRESET_NAME, autosave: true, badges: [] },
    { width: 360, touch: true, presetName: FIXTURE_PRESET_NAME, autosave: true, badges: [] },
]) {
    test.describe(`Prompt list header at ${width}px`, () => {
        test.use({ viewport: { width, height: 844 }, hasTouch: touch, isMobile: touch });

        test('a prompt switch press leaves Sort and Presets where they are', async ({ page }) => {
            await installFixture(page, { presetName, autosave });
            const ui = promptEditorDriver(page);
            await ui.open();
            const header = page.locator('.sb-prompt-list-header');
            await expect(header.locator('.sb-prompt-header-badge:not([hidden])')).toHaveText(badges);
            await waitForQuietFrames(page);
            await header.evaluate(bar => {
                const folds = () => ['presets', 'sort'].map(id => bar.querySelector(`[data-action-id="${id}"]`).hidden).join();
                window.sbHeaderFolds = [folds()];
                new MutationObserver(() => window.sbHeaderFolds.push(folds())).observe(bar, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
            });
            const enable = page.getByRole('switch', { name: 'Enable Main Prompt', exact: true });
            for (let press = 0; press < 2; press++) {
                await enable.click();
                await waitForQuietFrames(page, { frames: 20 });
            }
            expect(new Set(await page.evaluate(() => window.sbHeaderFolds)).size).toBe(1);
        });
    });
}
