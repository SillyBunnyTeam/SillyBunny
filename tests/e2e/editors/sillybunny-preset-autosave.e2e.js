import { expect, test } from '@playwright/test';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';
import { WELCOME_SELECTOR, applyWelcomeSettings } from '../../support/helpers/welcome-dialog.js';
import { toastWithText } from '../../support/helpers/toasts.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

const USER_PRESET = 'SB Autosave Test';
const SECOND_PRESET = 'SB Autosave Second';
const BUNDLED = Object.freeze({ openai: ['Default'], textgenerationwebui: ['Default'] });
const AUTOSAVE_DELAY_MS = 1000;

/**
 * Loads the app with every write intercepted before navigation.
 * @param {import('@playwright/test').Page} page
 * @param {{ firstRun?: boolean, autosave?: boolean|null }} [options] `autosave: null` leaves the key absent.
 */
async function loadApp(page, { firstRun = false, autosave = true } = {}) {
    // The tests move this clock through the autosave debounce instead of waiting it out. It runs at real speed otherwise.
    await page.clock.install();
    await page.addInitScript((selector) => {
        window.__welcomeWasOpen = false;
        new MutationObserver(() => {
            if (document.querySelector(selector)) window.__welcomeWasOpen = true;
        }).observe(document, { subtree: true, childList: true, attributes: true });
    }, WELCOME_SELECTOR);
    const saves = [];
    const origin = new URL(test.info().project.use.baseURL ?? 'http://127.0.0.1:4444').origin;
    const readOnlyEndpoints = new Set([
        '/api/characters/all', '/api/characters/chats', '/api/groups/all', '/api/backgrounds/all',
        '/api/avatars/get', '/api/stats/get', '/api/secrets/read', '/api/users/me',
    ]);
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/extensions/discover') {
            const extensions = await fetchJsonOrSkip(route);
            if (!extensions) return;
            return route.fulfill({ json: extensions.filter(extension => !extension.name.startsWith('third-party/')) });
        }
        if (url.pathname === '/api/presets/defaults') {
            return route.fulfill({ json: { names: BUNDLED[request.postDataJSON()?.apiId] ?? [] } });
        }
        if (url.pathname === '/api/presets/save') {
            const body = request.postDataJSON();
            saves.push(body);
            return route.fulfill({ json: { name: body?.name ?? '' } });
        }
        if (url.pathname === '/api/settings/save') return route.fulfill({ json: { version: Date.now() } });
        if (readOnlyEndpoints.has(url.pathname) || url.pathname.startsWith('/api/tokenizers/')) return route.fallback();
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) && url.pathname.startsWith('/api/')) {
            return route.fulfill({ json: {} });
        }
        return route.fallback();
    });
    // The catch-all above answers every write, so the writes are real to bootApp(): it keeps the account's first-run state.
    // bootApp() answers the Welcome dialog of a first run, so only the init script above can show that it opened.
    await bootApp(page, {
        writes: 'real',
        backend: 'openai',
        settings: (settings, answer) => {
            settings.firstRun = firstRun;
            applyWelcomeSettings(settings);
            if (autosave === null) delete settings.power_user.sb_preset_autosave;
            else settings.power_user.sb_preset_autosave = autosave;
            answer.request_compression = { ...answer.request_compression, enabled: false };
            // User presets cloned from the bundled defaults, so tests never depend on local preset files.
            const openaiDefault = answer.openai_settings[answer.openai_setting_names.indexOf('Default')];
            const textgenDefault = answer.textgenerationwebui_presets[answer.textgenerationwebui_preset_names.indexOf('Default')];
            for (const name of [USER_PRESET, SECOND_PRESET]) {
                answer.openai_settings.push(openaiDefault);
                answer.openai_setting_names.push(name);
                answer.textgenerationwebui_presets.push(textgenDefault);
                answer.textgenerationwebui_preset_names.push(name);
            }
        },
    });
    if (firstRun) expect(await page.evaluate(() => window.__welcomeWasOpen)).toBe(true);
    return saves;
}

async function selectPreset(page, apiId, name) {
    await page.evaluate(async ({ apiId, name }) => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        const manager = getPresetManager(apiId);
        await manager.selectPreset(manager.findPreset(name));
    }, { apiId, name });
}

async function openPanel(page, tab) {
    await openPage(page, `left:${tab}`);
    const panel = page.locator(`[data-sb-panel="${tab}"]`);
    await expect(panel).toHaveAttribute('aria-hidden', 'false');
    return panel;
}

/** Nudges the CC temperature slider with the keyboard, which produces trusted input events. */
async function nudgeTemperature(page, steps = 1) {
    const panel = await openPanel(page, 'sampling');
    const slider = panel.locator('#temp_openai');
    await slider.scrollIntoViewIfNeeded();
    await slider.focus();
    for (let step = 0; step < steps; step++) await page.keyboard.press('ArrowRight');
    return Number(await slider.inputValue());
}

// A write that the debounce starts reaches the route handler in real time, after the clock has moved.
const WRITE_TAIL_MS = 300;

/** Moves past the debounce of the last trusted edit, for checks that no save follows. */
async function waitPastDebounce(page) {
    await page.clock.runFor(AUTOSAVE_DELAY_MS + 700);
    // eslint-disable-next-line playwright/no-wait-for-timeout -- A write that was not sent has no event to wait for.
    await page.waitForTimeout(WRITE_TAIL_MS);
}

/** Moves through the debounce of the last trusted edit and waits for its save. */
async function expectSaves(page, saves, count) {
    await page.clock.runFor(AUTOSAVE_DELAY_MS);
    await expect.poll(() => saves.length, { intervals: [25] }).toBe(count);
}

const presetMenuButton = panel => panel.locator('[data-sb-preset-row]:visible').getByRole('button', { name: 'Preset Menu', exact: true });

async function openPresetMenu(page) {
    await presetMenuButton(await openPanel(page, 'prompting')).click();
    const menu = page.locator('.sb-action-menu[role="menu"]');
    await expect(menu).toBeVisible();
    return menu;
}

const readAutosave = page => page.evaluate(async () => (await import('/scripts/power-user.js')).power_user.sb_preset_autosave);

test('autosave defaults on for new installs', async ({ page }) => {
    await loadApp(page, { firstRun: true, autosave: null });
    expect(await readAutosave(page)).toBe(true);
});

test('autosave defaults off on upgrade', async ({ page }) => {
    await loadApp(page, { firstRun: false, autosave: null });
    expect(await readAutosave(page)).toBe(false);
});

test('an explicit saved setting wins over the first-run default', async ({ page }) => {
    await loadApp(page, { firstRun: true, autosave: false });
    expect(await page.evaluate(async () => (await import('/scripts/power-user.js')).power_user.sb_preset_autosave)).toBe(false);
});

test('edits in Sampling, Presets and Editor each save the owning preset once after the debounce', async ({ page }) => {
    const saves = await loadApp(page);
    await selectPreset(page, 'openai', USER_PRESET);
    await waitPastDebounce(page);
    expect(saves).toHaveLength(0);

    const temperature = await nudgeTemperature(page, 3);
    await page.clock.runFor(AUTOSAVE_DELAY_MS - 400);
    expect(saves, 'saves wait for the debounce').toHaveLength(0);
    await expectSaves(page, saves, 1);
    expect(saves[0]).toMatchObject({ apiId: 'openai', name: USER_PRESET });
    expect(saves[0].preset.temperature).toBeCloseTo(temperature);

    const presets = await openPanel(page, 'prompting');
    const maxTokens = presets.locator('#openai_max_tokens');
    await maxTokens.scrollIntoViewIfNeeded();
    await maxTokens.fill('777');
    await expectSaves(page, saves, 2);
    expect(saves[1]).toMatchObject({ apiId: 'openai', name: USER_PRESET, preset: { openai_max_tokens: 777 } });

    const editor = await openPanel(page, 'editor');
    await editor.locator('[data-prompt-id="impersonation_prompt_textarea"] .sb-prompt-row-name').click();
    const impersonation = editor.locator('.sb-prompt-textarea');
    await impersonation.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' autosaved');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expectSaves(page, saves, 3);
    expect(saves[2]).toMatchObject({ apiId: 'openai', name: USER_PRESET });
    expect(saves[2].preset.impersonation_prompt).toMatch(/ autosaved$/);

    await waitPastDebounce(page);
    expect(saves).toHaveLength(3);
});

test('Text Completions edits save the Text Completions preset', async ({ page }) => {
    const saves = await loadApp(page);
    await page.evaluate(() => $('#main_api').val('textgenerationwebui').trigger('change'));
    await selectPreset(page, 'textgenerationwebui', USER_PRESET);
    await waitPastDebounce(page);
    expect(saves).toHaveLength(0);

    const panel = await openPanel(page, 'sampling');
    const slider = panel.locator('#temp_textgenerationwebui');
    await slider.scrollIntoViewIfNeeded();
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    await expectSaves(page, saves, 1);
    expect(saves[0]).toMatchObject({ apiId: 'textgenerationwebui', name: USER_PRESET });
    await waitPastDebounce(page);
    expect(saves.map(save => save.apiId)).toEqual(['textgenerationwebui']);
});

test('interactions that change nothing save nothing', async ({ page }) => {
    const saves = await loadApp(page);
    await selectPreset(page, 'openai', USER_PRESET);
    const panel = await openPanel(page, 'sampling');
    await panel.locator('.sb-shell-panel-scroller').click({ position: { x: 4, y: 4 } });
    await panel.locator('#temp_openai').focus();
    await page.keyboard.press('Tab');
    await waitPastDebounce(page);
    expect(saves).toHaveLength(0);
});

test('programmatic changes never write a preset', async ({ page }) => {
    const saves = await loadApp(page);
    await selectPreset(page, 'openai', USER_PRESET);
    await selectPreset(page, 'openai', SECOND_PRESET);
    await page.evaluate(async () => {
        const { eventSource, event_types } = await import('/script.js');
        $('#temp_openai').val(1.37).trigger('input');
        $('#openai_max_tokens').val(321).trigger('input');
        $('#impersonation_prompt_textarea').val('programmatic').trigger('input');
        document.getElementById('temp_openai').dispatchEvent(new Event('input', { bubbles: true }));
        await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, 'SB Test Profile');
        $('#main_api').val('textgenerationwebui').trigger('change');
        $('#main_api').val('openai').trigger('change');
    });
    await selectPreset(page, 'openai', USER_PRESET);
    await waitPastDebounce(page);
    expect(saves).toHaveLength(0);
});

test('prompt editor drafts autosave only when committed through Save', async ({ page }) => {
    const saves = await loadApp(page);
    await selectPreset(page, 'openai', USER_PRESET);
    const panel = await openPanel(page, 'editor');
    await panel.locator('[data-prompt-id="main"] .sb-prompt-row-name').click();
    await panel.locator('.sb-prompt-textarea').fill('Committed editor prompt');
    await waitPastDebounce(page);
    expect(saves).toHaveLength(0);
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expectSaves(page, saves, 1);
    expect(saves[0]).toMatchObject({ apiId: 'openai', name: USER_PRESET });
    expect(saves[0].preset.prompts.find(prompt => prompt.identifier === 'main').content).toBe('Committed editor prompt');
    await waitPastDebounce(page);
    expect(saves).toHaveLength(1);
});

test('editing a bundled preset forks it once and keeps saving the copy', async ({ page }) => {
    const saves = await loadApp(page);
    await selectPreset(page, 'openai', 'Default');
    await nudgeTemperature(page);
    await expectSaves(page, saves, 1);
    expect(saves[0]).toMatchObject({ apiId: 'openai', name: 'Default (copy)' });
    await expect(toastWithText(page, 'Bundled presets are read-only. Your changes were saved to "Default (copy)".').first()).toBeAttached();
    await expect(page.locator('#settings_preset_openai option:checked')).toHaveText('Default (copy)');
    expect(await page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings.preset_settings_openai)).toBe('Default (copy)');

    const temperature = await nudgeTemperature(page);
    await expectSaves(page, saves, 2);
    expect(saves[1]).toMatchObject({ apiId: 'openai', name: 'Default (copy)' });
    expect(saves[1].preset.temperature).toBeCloseTo(temperature);
    expect(saves.filter(save => save.name === 'Default')).toHaveLength(0);
});

test('Update is disabled for bundled presets only and saves the same shape as autosave', async ({ page }) => {
    const saves = await loadApp(page, { autosave: false });
    const update = page.locator('#update_oai_preset');

    await selectPreset(page, 'openai', 'Default');
    await expect(update).toHaveAttribute('aria-disabled', 'true');
    let menu = await openPresetMenu(page);
    // An action that does not apply is left out of the menu, not drawn dimmed.
    await expect(menu.getByRole('menuitem', { name: 'Update', exact: true })).toHaveCount(0);
    await update.dispatchEvent('click');
    // eslint-disable-next-line playwright/no-wait-for-timeout -- A write that was not sent has no event to wait for.
    await page.waitForTimeout(WRITE_TAIL_MS);
    expect(saves).toHaveLength(0);
    await expect(menu.getByRole('menuitem', { name: 'Save As…', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();

    await selectPreset(page, 'openai', USER_PRESET);
    await expect(update).not.toHaveAttribute('aria-disabled', 'true');
    await expect(update).toHaveAttribute('title', 'Update current preset');

    await nudgeTemperature(page);
    await waitPastDebounce(page);
    expect(saves, 'autosave off never writes').toHaveLength(0);

    menu = await openPresetMenu(page);
    await expect(menu.getByRole('menuitem', { name: 'Update', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
    await menu.getByRole('menuitem', { name: 'Update', exact: true }).click();
    await expect(menu).toBeHidden();
    await expect.poll(() => saves.length).toBe(1);
    const updateBody = saves[0];

    await page.evaluate(async () => { (await import('/scripts/power-user.js')).power_user.sb_preset_autosave = true; });
    await nudgeTemperature(page);
    await expectSaves(page, saves, 2);
    expect(Object.keys(saves[1].preset).sort()).toEqual(Object.keys(updateBody.preset).sort());
    expect(saves[1].name).toBe(updateBody.name);
});

test('switching presets flushes the pending save to the previous preset first', async ({ page }) => {
    const saves = await loadApp(page);
    await selectPreset(page, 'openai', USER_PRESET);
    const editor = await openPanel(page, 'editor');
    await editor.locator('[data-prompt-id="impersonation_prompt_textarea"] .sb-prompt-row-name').click();
    const impersonation = editor.locator('.sb-prompt-textarea');
    await impersonation.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' before switch');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();

    await openPanel(page, 'prompting');
    await page.locator('#settings_preset_openai').selectOption({ label: SECOND_PRESET });
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toMatchObject({ apiId: 'openai', name: USER_PRESET });
    expect(saves[0].preset.impersonation_prompt).toMatch(/ before switch$/);
    await expect(page.locator('.popup:has-text("Unsaved changes")')).toHaveCount(0);
    await expect(page.locator('#settings_preset_openai option:checked')).toHaveText(SECOND_PRESET);
    await expect(page.locator('#impersonation_prompt_textarea')).not.toHaveValue(/ before switch$/);

    await waitPastDebounce(page);
    expect(saves).toHaveLength(1);
});

test('turning autosave off stops saves and restores the unsaved-changes guard', async ({ page }) => {
    const saves = await loadApp(page);
    await selectPreset(page, 'openai', USER_PRESET);
    const presets = await openPanel(page, 'prompting');
    const toggle = presets.locator('#sb_preset_autosave');
    await expect(toggle).toBeChecked();
    await toggle.scrollIntoViewIfNeeded();
    await presets.locator('label[for="sb_preset_autosave"]').click();
    await expect(toggle).not.toBeChecked();
    expect(await page.evaluate(async () => (await import('/scripts/power-user.js')).power_user.sb_preset_autosave)).toBe(false);

    await nudgeTemperature(page);
    await waitPastDebounce(page);
    expect(saves).toHaveLength(0);

    const editor = await openPanel(page, 'editor');
    await expect(editor.locator('[data-sb-editor-autosave]')).toHaveText('Autosave off');
    await editor.locator('[data-prompt-id="impersonation_prompt_textarea"] .sb-prompt-row-name').click();
    const impersonation = editor.locator('.sb-prompt-textarea');
    await impersonation.click();
    await page.keyboard.type('x');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await openPanel(page, 'prompting');
    await page.locator('#settings_preset_openai').selectOption({ label: SECOND_PRESET });
    await expect(page.locator('.popup:has-text("Unsaved changes")')).toBeVisible();
    expect(saves).toHaveLength(0);
});

test('Editor header shows autosave and read-only state', async ({ page }) => {
    await loadApp(page);
    await selectPreset(page, 'openai', 'Default');
    const editor = await openPanel(page, 'editor');
    // With autosave on and a writable preset the header shows no badge; a bundled preset adds Read-only.
    await expect(editor.locator('[data-sb-editor-autosave]')).toBeHidden();
    await expect(editor.locator('[data-sb-editor-read-only]')).toBeVisible();
    await selectPreset(page, 'openai', USER_PRESET);
    await expect(editor.locator('[data-sb-editor-read-only]')).toBeHidden();
});

test.describe('Editor header on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('both states lead the subtitle, the title stays whole and Presets moves into the list menu', async ({ page }) => {
        await loadApp(page, { autosave: false });
        await selectPreset(page, 'openai', 'Default');
        const editor = await openPanel(page, 'editor');
        const header = editor.locator('.sb-prompt-list-header');
        await expect(header).toHaveAttribute('data-narrow', 'true');
        const title = header.locator('.sb-list-header__title');
        await expect(title).toBeVisible();
        expect(await title.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        await expect(header.locator('.sb-prompt-header-badge:visible')).toHaveCount(0);
        const subtitle = header.locator('.sb-list-header__subtitle');
        // The separators between the parts are drawn by CSS, so the parts are read one by one.
        await expect(subtitle.locator(':scope > .sb-prompt-context:not([hidden])')).toHaveText(['Read-only · Autosave off', 'Default', 'Chat Completions', /^\d+ active · .+ tokens$/]);
        await expect(subtitle).toHaveAttribute('title', /^Read-only · Autosave Off · Default · Chat Completions · /);
        await expect(header.locator('[data-sb-editor-presets]')).toBeHidden();
        await header.getByRole('button', { name: 'Prompt List Actions', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Presets', exact: true }).click();
        await expect(page.locator('[data-sb-panel="prompting"]')).toHaveAttribute('aria-hidden', 'false');
    });
});

test('Editor header on a wide page keeps its badges on the title line and its Presets button', async ({ page }) => {
    await loadApp(page, { autosave: false });
    await selectPreset(page, 'openai', 'Default');
    const editor = await openPanel(page, 'editor');
    const header = editor.locator('.sb-prompt-list-header');
    await expect(header).toHaveAttribute('data-narrow', 'false');
    await expect(header.locator('.sb-list-header__lead .sb-prompt-header-badge:visible')).toHaveText(['Read-only', 'Autosave off']);
    await expect(header.locator('.sb-prompt-context--states')).toHaveText('');
    await expect(header.locator('button[data-sb-editor-presets]')).toBeVisible();
});

test('pressing the Preset Menu saves a pending edit before an action can run', async ({ page }) => {
    const saves = await loadApp(page);
    await selectPreset(page, 'openai', USER_PRESET);
    const presets = await openPanel(page, 'prompting');
    const maxTokens = presets.locator('#openai_max_tokens');
    await maxTokens.scrollIntoViewIfNeeded();
    await maxTokens.fill('778');
    const editedAt = Date.now();
    await presetMenuButton(presets).click();
    await expect.poll(() => saves.length, { intervals: [25] }).toBe(1);
    expect(Date.now() - editedAt, 'the press saves at once instead of after the debounce').toBeLessThan(AUTOSAVE_DELAY_MS);
    expect(saves[0]).toMatchObject({ apiId: 'openai', name: USER_PRESET, preset: { openai_max_tokens: 778 } });
    await expect(page.locator('.sb-action-menu[role="menu"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await waitPastDebounce(page);
    expect(saves).toHaveLength(1);
});

test('Edit Prompts and autosave sit below the preset row and Master Import/Export moves into the Text Completion Preset Menus', async ({ page }) => {
    await loadApp(page);
    const prompting = await openPanel(page, 'prompting');
    const placement = () => prompting.evaluate(panel => {
        const row = [...panel.querySelectorAll('[data-sb-preset-row]')].find(candidate => candidate.checkVisibility());
        const first = row?.closest('[id$="_api-presets"]')?.nextElementSibling;
        const rowName = element => ['data-sb-edit-prompts', 'data-sb-preset-autosave'].find(name => element?.hasAttribute(name)) ?? null;
        return { belowPreset: [rowName(first), rowName(first?.nextElementSibling)], masterVisible: document.getElementById('af_master_import').checkVisibility() };
    });
    const expected = { belowPreset: ['data-sb-edit-prompts', 'data-sb-preset-autosave'], masterVisible: false };
    const masterItems = async () => {
        await presetMenuButton(prompting).click();
        const menu = page.locator('.sb-action-menu[role="menu"]');
        await expect(menu).toBeVisible();
        const labels = await menu.locator('.sb-action-menu-label').allTextContents();
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        return labels.filter(label => label.startsWith('Master'));
    };

    expect(await placement()).toEqual(expected);
    expect(await masterItems()).toEqual([]);
    for (const api of ['textgenerationwebui', 'kobold', 'novel']) {
        await page.evaluate(api => window.$('#main_api').val(api).trigger('change'), api);
        await expect.poll(placement).toEqual(expected);
        expect(await masterItems()).toEqual(['Master Import…', 'Master Export…']);
    }
    await page.evaluate(() => window.$('#main_api').val('openai').trigger('change'));
    await expect.poll(placement).toEqual(expected);
});
