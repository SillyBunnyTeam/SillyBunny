import { expect, test } from '@playwright/test';
import { applyWelcomeSettings } from './helpers/welcome-dialog.js';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { protectMaintainerServer } from './helpers/maintainer-server.js';
import { waitForAppReady } from './helpers/app-ready.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });

async function bootApp(page, baseURL) {
    await protectMaintainerServer(page);
    const origin = new URL(baseURL).origin;
    let version = Date.now();
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/extensions/discover') {
            const extensions = await fetchJsonOrSkip(route);
            if (!extensions) return;
            return route.fulfill({ json: extensions.filter(ext => !ext.name.startsWith('third-party/')) });
        }
        if (url.pathname === '/api/settings/get') {
            const data = await fetchJsonOrSkip(route);
            if (!data) return;
            const settings = JSON.parse(data.settings);
            settings.firstRun = false;
            applyWelcomeSettings(settings);
            settings.power_user.auto_connect = false;
            data.request_compression = { ...data.request_compression, enabled: false };
            data.settings = JSON.stringify(settings);
            return route.fulfill({ json: data });
        }
        if (url.pathname.startsWith('/api/backends/')) return route.fulfill({ json: { data: [] } });
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) && url.pathname === '/api/settings/save') {
            return route.fulfill({ json: { version: ++version } });
        }
        return route.continue();
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page, { timeout: 60000 });
    await page.evaluate(() => {
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
        const NON_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
        window.__sbTextFocusEvents = [];
        document.addEventListener('focusin', event => {
            const target = event.target;
            if (!(target instanceof HTMLElement)) return;
            const tag = target.tagName;
            const isText = tag === 'TEXTAREA'
                || (tag === 'INPUT' && !NON_TEXT.has((target.getAttribute('type') || 'text').toLowerCase()))
                || target.isContentEditable;
            if (!isText) return;
            window.__sbTextFocusEvents.push(`${tag.toLowerCase()}${target.id ? '#' + target.id : ''}${target.className ? '.' + String(target.className).trim().split(/\s+/).join('.') : ''}`);
        }, true);
    });
}

const clearFocusLog = page => page.evaluate(() => { window.__sbTextFocusEvents.length = 0; });
const readFocusLog = page => page.evaluate(() => [...window.__sbTextFocusEvents]);
const isTextFocused = page => page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    const NON_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
    return active.tagName === 'TEXTAREA'
        || (active.tagName === 'INPUT' && !NON_TEXT.has((active.getAttribute('type') || 'text').toLowerCase()))
        || active.isContentEditable;
});

test.describe('mobile touch devices never auto-focus text inputs on tab or screen transitions', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('switching tabs, pickers, list editors, and settings search keeps text inputs unfocused until tapped', async ({ page, baseURL }) => {
        test.setTimeout(120000);
        await bootApp(page, baseURL);

        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
        await clearFocusLog(page);

        // Backend -> Connections -> Select picker
        await page.locator('#sb-left-shell-toggle').tap();
        await expect(page.locator('#sb-settings-page')).toBeVisible();
        await page.evaluate(() => window.SillyBunnyShell.openTab('left', 'connections'));
        const pickerTrigger = page.locator('#sb-settings-content .ds-select-row:visible').first();
        await expect(pickerTrigger).toBeVisible();
        await pickerTrigger.tap();
        const pickerSheet = page.locator('.sb-picker-sheet:visible');
        await expect(pickerSheet).toBeVisible();
        await expect(pickerSheet.locator('.sb-picker__search')).not.toBeFocused();
        expect(await readFocusLog(page)).toEqual([]);

        // Manual tap on picker search focuses it normally.
        await pickerSheet.locator('.sb-picker__search').tap();
        await expect(pickerSheet.locator('.sb-picker__search')).toBeFocused();
        await page.evaluate(() => document.querySelector('.sb-action-sheet-backdrop')?.click());
        await expect(pickerSheet).toBeHidden();
        await clearFocusLog(page);

        // Prompt Editor -> open first prompt item
        await page.evaluate(() => window.SillyBunnyShell.openTab('left', 'editor'));
        const promptRow = page.locator('#sb-settings-content .ds-entity-row:visible').first();
        await expect(promptRow).toBeVisible();
        await promptRow.tap();
        await expect(page.locator('#sb-prompt-form_name')).toBeVisible();
        await expect(page.locator('#sb-prompt-form_name')).not.toBeFocused();
        expect(await readFocusLog(page)).toEqual([]);

        // Persona Editor -> open first persona item
        await page.evaluate(() => window.SillyBunnyShell.openTab('characters', 'persona'));
        const personaRow = page.locator('#sb-settings-content .ds-entity-row:visible').first();
        await expect(personaRow).toBeVisible();
        await personaRow.tap();
        const personaName = page.locator('#sb-settings-content .sb-persona-entry-name');
        await expect(personaName).toBeVisible();
        await expect(personaName).not.toBeFocused();
        expect(await readFocusLog(page)).toEqual([]);

        // Focusing a field manually then switching tabs blurs it so the keyboard dismisses.
        await personaName.tap();
        await expect(personaName).toBeFocused();
        await page.evaluate(() => window.SillyBunnyShell.openTab('right', 'appearance'));
        await expect(personaName).not.toBeFocused();
        expect(await isTextFocused(page)).toBe(false);

        // Returning to the sidebar and tapping Settings Search asks to type, so the search box takes the focus.
        await clearFocusLog(page);
        await page.locator('#sb-settings-back').tap();
        const searchToggle = page.locator('#sb-settings-search-toggle');
        await expect(searchToggle).toBeVisible();
        await searchToggle.tap();
        const searchInput = page.locator('#sb-settings-search-input');
        await expect(searchInput).toBeVisible();
        await expect(searchInput).toBeFocused();
    });

    test('opening chat, side panels, Conversation Mode, Popup.show.input, and openDialog skips text autofocus', async ({ page, baseURL }) => {
        test.setTimeout(120000);
        await bootApp(page, baseURL);
        await clearFocusLog(page);

        // Open first character chat.
        await page.evaluate(() => window.SillyBunnyShell.openTab('characters', 'characters'));
        const firstCharacter = page.locator('.sb-character-list .ds-entity-row:visible, .sb-character-list .character_select:visible').first();
        await expect(firstCharacter).toBeVisible();
        await firstCharacter.tap();
        await expect(page.locator('#send_textarea')).toBeVisible();
        await expect(page.locator('#send_textarea')).not.toBeFocused();
        // Verify delayed chat autofocus timer does not fire onto #send_textarea.
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)));
        await expect(page.locator('#send_textarea')).not.toBeFocused();
        expect(await readFocusLog(page)).toEqual([]);

        // Open Author's Note side panel.
        await page.evaluate(async () => {
            const { openSidePanel } = await import('/scripts/sillybunny-editor/side-panel.js');
            openSidePanel('floatingPrompt');
        });
        await expect(page.locator('#extension_floating_prompt')).toBeVisible();
        await expect(page.locator('#extension_floating_prompt')).not.toBeFocused();
        expect(await readFocusLog(page)).toEqual([]);
        await page.evaluate(async () => {
            const { closeSidePanel } = await import('/scripts/sillybunny-editor/side-panel.js');
            closeSidePanel('floatingPrompt');
        });

        // Switch to Conversation Mode.
        await page.locator('#sb-mode-toggle').tap();
        const convoOption = page.locator('.sb-mode-menu-item').filter({ hasText: /Conversation/i });
        await expect(convoOption).toBeVisible();
        await convoOption.tap();
        const convoInput = page.locator('#sb_conversation_input');
        await expect(convoInput).toBeVisible();
        await expect(convoInput).not.toBeFocused();
        expect(await readFocusLog(page)).toEqual([]);
        await convoInput.tap();
        await expect(convoInput).toBeFocused();

        // A prompt that no tap opens must not fire even a synchronous focusin on its textarea during showModal().
        // page.evaluate() and Playwright's polling grant a user activation for a few seconds, so a timer opens it after that.
        await clearFocusLog(page);
        await page.evaluate(async () => {
            const { Popup } = await import('/scripts/popup.js');
            setTimeout(() => { window.__sbTestPopupPromise = Popup.show.input('Rename item', 'Enter a name:', 'Draft'); }, 6000);
        });
        await page.waitForTimeout(7000);
        const popupInput = page.locator('dialog.popup[open] .popup-input');
        await expect(popupInput).toBeVisible();
        await expect(popupInput).not.toBeFocused();
        expect(await readFocusLog(page)).toEqual([]);
        await popupInput.tap();
        await expect(popupInput).toBeFocused();
        await page.locator('dialog.popup[open] .popup-button-cancel').tap();
        await page.evaluate(() => window.__sbTestPopupPromise);

        // openDialog with an autofocus text input must not auto-focus it on touch.
        await clearFocusLog(page);
        await page.evaluate(async () => {
            const { openDialog } = await import('/scripts/sillybunny-editor/dialog.js');
            const wrap = document.createElement('div');
            const input = document.createElement('input');
            input.id = 'sb-touch-test-input';
            input.type = 'text';
            input.setAttribute('autofocus', '');
            wrap.append(input);
            window.__sbTestDialog = openDialog({ title: 'Touch Test', content: wrap });
        });
        const dialogInput = page.locator('#sb-touch-test-input');
        await expect(dialogInput).toBeVisible();
        await expect(dialogInput).not.toBeFocused();
        expect(await readFocusLog(page)).toEqual([]);
        await page.evaluate(() => window.__sbTestDialog?.forceClose());
    });

    test('a physical key press on a touch tablet unlocks dialog auto-focus and a later touch tap suppresses it again', async ({ page, baseURL }) => {
        test.setTimeout(120000);
        await bootApp(page, baseURL);

        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);

        const openAutofocusDialog = async (id) => {
            await page.evaluate(async (inputId) => {
                const { openDialog } = await import('/scripts/sillybunny-editor/dialog.js');
                const wrap = document.createElement('div');
                const input = document.createElement('input');
                input.id = inputId;
                input.type = 'text';
                input.setAttribute('autofocus', '');
                wrap.append(input);
                window.__sbTabletDialog = openDialog({ title: 'Tablet Test', content: wrap });
            }, id);
        };

        await openAutofocusDialog('sb-tablet-before-key');
        await expect(page.locator('#sb-tablet-before-key')).not.toBeFocused();
        await page.evaluate(() => window.__sbTabletDialog?.forceClose());

        await page.keyboard.press('Tab');
        await openAutofocusDialog('sb-tablet-after-key');
        await expect(page.locator('#sb-tablet-after-key')).toBeFocused();
        await page.evaluate(() => window.__sbTabletDialog?.forceClose());

        await page.locator('body').tap({ position: { x: 195, y: 420 } });
        await openAutofocusDialog('sb-tablet-after-touch');
        await expect(page.locator('#sb-tablet-after-touch')).not.toBeFocused();
        await page.evaluate(() => window.__sbTabletDialog?.forceClose());
    });
});

test.describe('desktop fine-pointer devices preserve keyboard auto-focus', () => {
    test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

    test('pickers, Popup.show.input, openDialog, and Settings Search still auto-focus on desktop', async ({ page, baseURL }) => {
        test.setTimeout(120000);
        await bootApp(page, baseURL);

        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(false);

        await page.evaluate(() => window.SillyBunnyShell.openTab('left', 'connections'));
        const pickerTrigger = page.locator('#sb-settings-content .ds-select-row:visible').first();
        await expect(pickerTrigger).toBeVisible();
        await pickerTrigger.click();
        const pickerSearch = page.locator('.sb-picker:visible .sb-picker__search');
        await expect(pickerSearch).toBeFocused();
        await page.keyboard.press('Escape');

        await page.locator('#sb-settings-search-toggle').click();
        await expect(page.locator('#sb-settings-search-input')).toBeFocused();

        await page.evaluate(async () => {
            const { Popup } = await import('/scripts/popup.js');
            window.__sbDesktopPopupPromise = Popup.show.input('Rename item', 'Enter a name:', 'Draft');
        });
        await expect(page.locator('dialog.popup[open] .popup-input')).toBeFocused();
        await page.locator('dialog.popup[open] .popup-button-cancel').click();
        await page.evaluate(() => window.__sbDesktopPopupPromise);

        await page.evaluate(async () => {
            const { openDialog } = await import('/scripts/sillybunny-editor/dialog.js');
            const wrap = document.createElement('div');
            const input = document.createElement('input');
            input.id = 'sb-desktop-test-input';
            input.type = 'text';
            wrap.append(input);
            window.__sbDesktopDialog = openDialog({ title: 'Desktop Test', content: wrap });
        });
        await expect(page.locator('#sb-desktop-test-input')).toBeFocused();
        await page.evaluate(() => window.__sbDesktopDialog?.forceClose());
    });
});
