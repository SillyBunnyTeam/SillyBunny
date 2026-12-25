import { expect, test } from '@playwright/test';
import { showSettingsSidebar } from '../../support/helpers/settings-phone-pane.js';
import { TOAST_MESSAGE_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

// Customize > Appearance: Custom CSS is a row of the UI Theme group that opens a Window with the editor, and
// "Reset Theme to Default Libadwaita Dark" asks first and then restores the shipped theme and the look settings beside it.

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 90_000 });

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

const MESSAGE = 'Theme reset to default Libadwaita Dark';
const BODY = 'Theme settings and custom CSS will be wiped. This is irreversible!';

/** What the page starts with: every key the reset writes is off its default. */
const IN_SCOPE_START = {
    theme: 'Libadwaita Light',
    main_text_color: 'rgba(1, 2, 3, 1)',
    italics_text_color: 'rgba(4, 5, 6, 1)',
    underline_text_color: 'rgba(7, 8, 9, 1)',
    quote_text_color: 'rgba(10, 11, 12, 1)',
    blur_tint_color: 'rgba(13, 14, 15, 0.5)',
    chat_tint_color: 'rgba(16, 17, 18, 0.5)',
    user_mes_blur_tint_color: 'rgba(19, 20, 21, 0.5)',
    bot_mes_blur_tint_color: 'rgba(22, 23, 24, 0.5)',
    shadow_color: 'rgba(25, 26, 27, 0.5)',
    border_color: 'rgba(28, 29, 30, 0.5)',
    custom_css: '.sb-reset-probe { color: red; }',
    'customCSS-bg-blur': 4,
    'customCSS-bg-opacity': 0.5,
    sheldBlurStrength: 3,
    sheldBackgroundColor: 'rgba(1, 1, 1, 0.5)',
    blur_strength: 5,
    shadow_width: 4,
    google_font: 'Inter',
};
/** Settings that are not theme settings: Reset leaves them as they were. */
const OUT_OF_SCOPE_START = {
    chat_width: 70,
    font_scale: 1.2,
    line_spacing: 1.4,
    message_margin_size: 2,
    avatar_style: 1,
    chat_display: 1,
    reduced_motion: true,
    fast_ui_mode: false,
    noShadows: true,
    waifuMode: true,
};
const RESET = {
    theme: 'Libadwaita Dark',
    main_text_color: 'rgba(255, 255, 255, 1)',
    italics_text_color: 'rgba(170, 170, 172, 1)',
    underline_text_color: 'rgba(170, 170, 172, 1)',
    quote_text_color: 'rgba(129, 208, 255, 1)',
    blur_tint_color: 'rgba(34, 34, 38, 0.9)',
    chat_tint_color: 'rgba(29, 29, 32, 0.9)',
    user_mes_blur_tint_color: 'rgba(29, 29, 32, 0.9)',
    bot_mes_blur_tint_color: 'rgba(29, 29, 32, 0.9)',
    shadow_color: 'rgba(0, 0, 6, 0.36)',
    border_color: 'rgba(0, 0, 6, 0.5)',
    custom_css: '',
    'customCSS-bg-blur': 0,
    'customCSS-bg-opacity': 1,
    sheldBlurStrength: 0,
    sheldBackgroundColor: 'transparent',
    blur_strength: 13,
    shadow_width: 2,
    google_font: '',
};

async function loadSettings(page, baseURL, { powerUser = {}, editSavedLibadwaita = false } = {}) {
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(baseURL).hostname);
    const saved = [];
    const themeSaves = [];
    let version = 1_000_000_000_000_000;
    await page.route('**/api/settings/save', route => {
        saved.push(route.request().postDataJSON());
        return route.fulfill({ json: { result: 'ok', version: ++version } });
    });
    await page.route('**/api/themes/save', route => {
        themeSaves.push(route.request().postDataJSON());
        return route.fulfill({ json: { result: 'ok' } });
    });
    await bootApp(page, {
        writes: 'stubbed',
        settings: (settings, answer) => {
            Object.assign(settings.power_user, powerUser);
            if (editSavedLibadwaita) {
                // The server never overwrites an edited copy of a bundled theme, so a user's "Libadwaita" can differ from the shipped file.
                answer.themes = answer.themes.map(theme => theme.name === 'Libadwaita Dark'
                    ? { ...theme, quote_text_color: 'rgba(200, 0, 0, 1)', main_text_color: 'rgba(9, 9, 9, 1)', custom_css: '.edited { color: red; }' }
                    : theme);
            }
            answer.request_compression = { ...answer.request_compression, enabled: false };
        },
    });
    return { saved, themeSaves };
}

async function openAppearance(page) {
    await openPage(page, 'right:appearance');
    const panel = page.locator('[data-sb-panel="appearance"]');
    await expect(panel).toHaveAttribute('aria-hidden', 'false');
    return panel;
}

const themeGroup = panel => panel.locator('[data-sb-category="ui-theme"]');
const cssRow = panel => themeGroup(panel).locator('[data-sb-editor-field="custom-css"]');
const resetRow = panel => themeGroup(panel).locator('[data-sb-editor-field="theme-reset"]');
const cssWindow = page => page.locator('.sb-custom-css-window');
const alertOf = page => page.locator('[role="alertdialog"]');
const bodyColor = page => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--SmartThemeBodyColor').trim());

/** The `power_user` of the last settings save a test saw, or undefined before one. */
const lastSaved = saved => saved.at(-1)?.power_user;

async function openWindow(page, panel) {
    await cssRow(panel).scrollIntoViewIfNeeded();
    await cssRow(panel).click();
    await expect(cssWindow(page)).toBeVisible();
}

async function confirmReset(page, panel, response) {
    await resetRow(panel).scrollIntoViewIfNeeded();
    await resetRow(panel).click();
    await expect(alertOf(page)).toBeVisible();
    await alertOf(page).getByRole('button', { name: response, exact: true }).click();
    await expect(alertOf(page)).toHaveCount(0);
}

for (const viewport of VIEWPORTS) {
    test.describe(`at ${viewport.width}x${viewport.height}`, () => {
        test.use({ viewport });

        test('the UI Theme group lists Custom CSS and then the reset row, and the old Custom CSS group is gone', async ({ page, baseURL }) => {
            await loadSettings(page, baseURL);
            const panel = await openAppearance(page);
            const rows = themeGroup(panel).locator('> .ds-pref-group > .ds-row');
            await expect(rows.last()).toHaveAttribute('data-sb-editor-field', 'theme-reset');
            await expect(rows.nth(-2)).toHaveAttribute('data-sb-editor-field', 'custom-css');
            await expect(cssRow(panel)).toContainText('Custom CSS');
            await expect(cssRow(panel).locator('.ds-row__chevron')).toHaveCount(1);
            await expect(resetRow(panel)).toContainText('Reset Theme to Default Libadwaita Dark');
            await expect(panel.locator('[data-sb-category="custom-css"]')).toHaveCount(0);
            await expect(page.locator('#customCSS')).toHaveCount(1);
            await expect(page.locator('#customCSS')).toBeHidden();
        });

        test('the row opens a Window whose editor edits and saves #customCSS, with the wand and the save state in its header bar', async ({ page, baseURL }) => {
            const { themeSaves } = await loadSettings(page, baseURL);
            const panel = await openAppearance(page);
            await openWindow(page, panel);
            const dialog = cssWindow(page);

            await expect(dialog.getByRole('heading', { name: 'Custom CSS' })).toBeVisible();
            const editor = dialog.locator('#customCSS');
            await expect(editor).toBeVisible();
            const size = await editor.evaluate(node => ({ height: node.getBoundingClientRect().height, family: getComputedStyle(node).fontFamily }));
            expect(size.height).toBeGreaterThan(viewport.height * 0.4);
            expect(size.family.toLowerCase()).toContain('mono');
            await expect(dialog.locator('.ds-row-textarea__expand')).toBeHidden();

            const header = dialog.locator('.sb-dialog__header-end');
            await expect(header.locator('#custom_css_ai_wand')).toBeVisible();
            await expect(header.locator('#custom_css_save_state')).toBeVisible();

            await editor.fill('.sb-window-probe { color: rgb(1, 2, 3); }');
            await expect(page.locator('#custom-style')).toHaveJSProperty('textContent', '.sb-window-probe { color: rgb(1, 2, 3); }');
            await expect(header.locator('#custom_css_save_state')).toHaveClass(/custom_css_save_state_dirty/);
            await header.locator('#custom_css_save_state').click();
            await expect.poll(() => themeSaves.at(-1)?.custom_css).toBe('.sb-window-probe { color: rgb(1, 2, 3); }');
            await expect(header.locator('#custom_css_save_state')).not.toHaveClass(/custom_css_save_state_dirty/);

            await header.locator('#custom_css_ai_wand').click();
            await expect(page.getByRole('heading', { name: 'Generate Custom CSS' })).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.getByRole('heading', { name: 'Generate Custom CSS' })).toBeHidden();
            await expect(dialog).toBeVisible();
        });

        test('a button that an extension appends to the upstream #CustomCSS-block > h4 sits in the Window header, before and after Appearance is first shown', async ({ page, baseURL }) => {
            await loadSettings(page, baseURL);
            // The extension runs at start-up, long before the user opens Customize.
            const appended = await page.evaluate(() => {
                const h4 = document.querySelector('#CustomCSS-block > h4');
                if (!h4) return false;
                const button = document.createElement('span');
                button.className = 'menu_button menu_button_icon fa-solid fa-list-check qa-early-trigger';
                button.title = 'Early trigger';
                h4.append(button);
                return true;
            });
            expect(appended).toBe(true);
            const panel = await openAppearance(page);
            await expect(page.locator('#CustomCSS-block > h4')).toBeHidden();
            await expect(page.locator('#CustomCSS-block > h4')).toBeEmpty();

            await page.evaluate(() => {
                const button = document.createElement('span');
                button.className = 'menu_button menu_button_icon fa-solid fa-list-check qa-late-trigger';
                button.title = 'Late trigger';
                document.querySelector('#CustomCSS-block > h4').append(button);
            });

            await openWindow(page, panel);
            const header = cssWindow(page).locator('.sb-dialog__header-end');
            await expect(header.locator('.qa-early-trigger')).toBeVisible();
            await expect(header.locator('.qa-late-trigger')).toBeVisible();
            await expect(header.locator('#custom_css_save_state')).toBeVisible();
            await expect(header.locator('#custom_css_ai_wand')).toBeVisible();
            await expect(header.getByRole('button', { name: 'Close' })).toBeVisible();

            await page.evaluate(() => {
                const button = document.createElement('span');
                button.className = 'menu_button menu_button_icon fa-solid fa-list-check qa-open-trigger';
                document.querySelector('#CustomCSS-block > h4').append(button);
            });
            await expect(header.locator('.qa-open-trigger')).toBeVisible();
            await expect(header.getByRole('button', { name: 'Close' })).toBeVisible();

            await page.evaluate(() => {
                document.querySelector('#CustomCSS-block > h4').append(document.querySelector('.qa-open-trigger'));
            });
            await expect(header.locator('.qa-open-trigger')).toHaveCount(1);
            await expect(header.locator('.qa-open-trigger')).toBeVisible();
            await expect(page.locator('#CustomCSS-block > h4')).toBeEmpty();

            await page.keyboard.press('Escape');
            await expect(cssWindow(page)).toHaveCount(0);
            await cssRow(panel).click();
            for (const name of ['qa-early-trigger', 'qa-late-trigger', 'qa-open-trigger']) {
                await expect(cssWindow(page).locator(`.sb-dialog__header-end .${name}`)).toHaveCount(1);
                await expect(cssWindow(page).locator(`.sb-dialog__header-end .${name}`)).toBeVisible();
            }
        });

        test('a button that an extension removes from #CustomCSS-block > h4 stays removed, while the Window is open or closed', async ({ page, baseURL }) => {
            await loadSettings(page, baseURL);
            await page.evaluate(() => {
                for (const name of ['qa-keep-trigger', 'qa-gone-open-trigger', 'qa-gone-closed-trigger']) {
                    const button = document.createElement('span');
                    button.className = `menu_button menu_button_icon fa-solid fa-list-check ${name}`;
                    document.querySelector('#CustomCSS-block > h4').append(button);
                }
            });
            const panel = await openAppearance(page);
            const buttons = name => page.locator(`.${name}`);

            // Removed while the Window is closed: the buttons wait in the hidden home of the editor.
            await page.evaluate(() => document.querySelector('.qa-gone-closed-trigger').remove());
            await openWindow(page, panel);
            const header = cssWindow(page).locator('.sb-dialog__header-end');
            await expect(header.locator('.qa-keep-trigger')).toBeVisible();
            await expect(buttons('qa-gone-closed-trigger')).toHaveCount(0);

            await page.evaluate(() => document.querySelector('.qa-gone-open-trigger').remove());
            await expect(buttons('qa-gone-open-trigger')).toHaveCount(0);

            await page.keyboard.press('Escape');
            await expect(cssWindow(page)).toHaveCount(0);
            await expect(buttons('qa-gone-open-trigger')).toHaveCount(0);
            await expect(buttons('qa-gone-closed-trigger')).toHaveCount(0);
            await cssRow(panel).click();
            await expect(cssWindow(page).locator('.sb-dialog__header-end .qa-keep-trigger')).toBeVisible();
            await expect(buttons('qa-gone-open-trigger')).toHaveCount(0);
            await expect(buttons('qa-gone-closed-trigger')).toHaveCount(0);
            await expect(cssWindow(page).locator('.sb-dialog__header-end #custom_css_save_state')).toBeVisible();
        });

        test('with no extension, the compatibility h4 of #CustomCSS-block stays hidden and the Window header holds only its own controls', async ({ page, baseURL }) => {
            await loadSettings(page, baseURL);
            await expect(page.locator('#CustomCSS-block > h4')).toHaveCount(1);
            await expect(page.locator('#CustomCSS-block > h4')).toBeHidden();
            const panel = await openAppearance(page);
            await openWindow(page, panel);
            const header = cssWindow(page).locator('.sb-dialog__header-end');
            await expect(header.locator('.menu_button')).toHaveCount(2);
            await expect(page.locator('#CustomCSS-block > h4')).toHaveCount(1);
            await expect(page.locator('#CustomCSS-block > h4')).toBeHidden();
        });

        test('Escape and Close return focus to the row, and #customCSS keeps its value while the Window is closed', async ({ page, baseURL }) => {
            await loadSettings(page, baseURL);
            const panel = await openAppearance(page);
            await openWindow(page, panel);
            await cssWindow(page).locator('#customCSS').fill('.sb-keep { color: blue; }');

            await page.keyboard.press('Escape');
            await expect(cssWindow(page)).toHaveCount(0);
            await expect(cssRow(panel)).toBeFocused();
            await expect(page.locator('#customCSS')).toBeHidden();
            await expect(page.locator('#customCSS')).toHaveValue('.sb-keep { color: blue; }');
            await expect(page.locator('#custom-style')).toHaveJSProperty('textContent', '.sb-keep { color: blue; }');

            await cssRow(panel).click();
            await expect(cssWindow(page).locator('#customCSS')).toHaveValue('.sb-keep { color: blue; }');
            await cssWindow(page).getByRole('button', { name: 'Close' }).click();
            await expect(cssWindow(page)).toHaveCount(0);
            await expect(cssRow(panel)).toBeFocused();
        });

        test('the Apply Custom CSS switch shows the applied state after /custom-css and a theme switch while the Window is closed', async ({ page, baseURL }) => {
            // The live CSS equals the saved copy of Libadwaita Dark, so the switch to Libadwaita Light asks nothing.
            await loadSettings(page, baseURL, { powerUser: { theme: 'Libadwaita Dark', custom_css: '.edited { color: red; }' }, editSavedLibadwaita: true });
            const panel = await openAppearance(page);
            const runCommand = command => page.evaluate(text => window.SillyTavern.getContext().executeSlashCommandsWithOptions(text), command);
            const expectSwitch = async (checked) => {
                await openWindow(page, panel);
                const toggle = cssWindow(page).locator('[data-sb-editor-field="custom-css-enabled"] #customCSSEnabled');
                await expect(toggle).toBeVisible();
                await expect(toggle).toBeChecked({ checked });
                await page.keyboard.press('Escape');
                await expect(cssWindow(page)).toHaveCount(0);
            };

            await expectSwitch(true);

            await runCommand('/custom-css off');
            await expect(page.locator('#custom-style')).toHaveJSProperty('textContent', '');
            await expectSwitch(false);

            await runCommand('/custom-css on');
            await expect(page.locator('#custom-style')).toHaveJSProperty('textContent', '.edited { color: red; }');
            await expectSwitch(true);

            await runCommand('/custom-css off');
            await runCommand('/theme Libadwaita Light');
            await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().powerUserSettings.theme)).toBe('Libadwaita Light');
            expect(await page.evaluate(() => window.SillyTavern.getContext().powerUserSettings.custom_css_enabled)).toBe(false);
            await expectSwitch(false);
        });

        test('settings search finds Custom CSS and leaves its row showing', async ({ page, baseURL }) => {
            await loadSettings(page, baseURL);
            await openPage(page, 'right:appearance');
            await expect(page.locator('button[data-sb-settings-tab="appearance"]')).toHaveAttribute('aria-selected', 'true');
            await showSettingsSidebar(page);
            const toggle = page.locator('#sb-settings-search-toggle');
            await toggle.click();
            await expect(toggle).toHaveAttribute('aria-expanded', 'true');
            await page.locator('#sb-settings-search-input').fill('Custom CSS');
            const panel = page.locator('[data-sb-panel="appearance"]');
            await expect(page.locator('button[data-sb-settings-tab="appearance"] .sb-settings-tab-badge')).toHaveText(/^[1-9]\d*$/);
            await expect(cssRow(panel)).not.toHaveClass(/sb-settings-row--filtered/);
            await expect(resetRow(panel)).toHaveClass(/sb-settings-row--filtered/);
        });

        test('Cancel and Escape on the reset confirmation change nothing', async ({ page, baseURL }) => {
            const { saved } = await loadSettings(page, baseURL, { powerUser: { ...IN_SCOPE_START, ...OUT_OF_SCOPE_START } });
            const panel = await openAppearance(page);
            await resetRow(panel).scrollIntoViewIfNeeded();
            await resetRow(panel).click();
            const alert = alertOf(page);
            await expect(alert.getByRole('heading', { name: 'Reset Theme?' })).toBeVisible();
            await expect(alert).toContainText(BODY);
            await expect(alert.getByRole('button', { name: 'Cancel' })).toBeVisible();
            await expect(alert.getByRole('button', { name: 'Reset', exact: true })).toBeVisible();
            const before = saved.length;

            await alert.getByRole('button', { name: 'Cancel' }).click();
            await expect(alert).toHaveCount(0);
            await resetRow(panel).click();
            await expect(alert).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(alert).toHaveCount(0);

            await expect(page.locator('#customCSS')).toHaveValue(IN_SCOPE_START.custom_css);
            await expect(page.locator('#themes')).toHaveValue('Libadwaita Light');
            expect(await bodyColor(page)).toBe(IN_SCOPE_START.main_text_color);
            await expect(page.locator(TOAST_MESSAGE_SELECTOR, { hasText: MESSAGE })).toHaveCount(0);
            expect(saved.slice(before).filter(body => body.power_user.custom_css !== IN_SCOPE_START.custom_css)).toEqual([]);
        });

        test('Reset restores every key in scope, clears Custom CSS, leaves the other settings and shows the notice', async ({ page, baseURL }) => {
            const { saved } = await loadSettings(page, baseURL, { powerUser: { ...IN_SCOPE_START, ...OUT_OF_SCOPE_START } });
            const panel = await openAppearance(page);
            await confirmReset(page, panel, 'Reset');

            await expect(page.locator(TOAST_MESSAGE_SELECTOR, { hasText: MESSAGE })).toHaveCount(1);
            await expect(page.locator('#customCSS')).toHaveValue('');
            await expect(page.locator('#custom-style')).toHaveJSProperty('textContent', '');
            await expect(page.locator('#themes')).toHaveValue('Libadwaita Dark');
            await expect(themeGroup(panel).locator('.ds-select-row__value')).toHaveText('Libadwaita Dark');
            await expect(page.locator('#blur_strength')).toHaveValue('13');
            await expect(page.locator('#shadow_width')).toHaveValue('2');
            expect(await bodyColor(page)).toBe(RESET.main_text_color);

            await expect.poll(() => lastSaved(saved)?.custom_css).toBe('');
            const power = lastSaved(saved);
            for (const [key, value] of Object.entries(RESET)) expect(power[key], key).toBe(value);
            for (const [key, value] of Object.entries(OUT_OF_SCOPE_START)) expect(power[key], key).toBe(value);
        });

        test('Reset takes the shipped theme, not the user\'s edited copy of Libadwaita', async ({ page, baseURL }) => {
            const { saved } = await loadSettings(page, baseURL, { powerUser: { ...IN_SCOPE_START }, editSavedLibadwaita: true });
            const panel = await openAppearance(page);
            await confirmReset(page, panel, 'Reset');
            await expect.poll(() => lastSaved(saved)?.quote_text_color).toBe(RESET.quote_text_color);
            expect(lastSaved(saved).main_text_color).toBe(RESET.main_text_color);
            expect(lastSaved(saved).custom_css).toBe('');
        });
    });
}
