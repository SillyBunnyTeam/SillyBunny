import { expect, test } from '@playwright/test';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

async function bootTouchPage(page, baseURL) {
    const origin = new URL(baseURL).origin;
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/extensions/discover') {
            const extensions = await fetchJsonOrSkip(route);
            if (!extensions) return;
            return route.fulfill({ json: extensions.filter(ext => !ext.name.startsWith('third-party/')) });
        }
        if (url.pathname.startsWith('/api/backends/')) return route.fulfill({ json: { data: [] } });
        return route.fallback();
    });
    await bootApp(page, {
        writes: 'stubbed',
        settings: (settings, answer) => {
            settings.power_user.auto_connect = false;
            answer.request_compression = { ...answer.request_compression, enabled: false };
        },
    });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));
}

const activeElementId = page => page.evaluate(() => document.activeElement?.id ?? document.activeElement?.className ?? '');

/** Adds a button whose click opens a prompt in the same task, as a Rename button does. */
async function addPromptButton(page) {
    await page.evaluate(() => {
        document.getElementById('sb-test-rename')?.remove();
        const button = document.createElement('button');
        button.id = 'sb-test-rename';
        button.textContent = 'Rename';
        button.style.cssText = 'position:fixed;top:80px;left:20px;z-index:99999;width:120px;height:48px';
        button.addEventListener('click', () => {
            window.__sbPromptResult = window.Popup.show.input('Rename', 'New name:', 'Draft');
        });
        document.body.append(button);
    });
}

/** Mounts #sb-test-popover and stores the active element's id or tag name in window.__sbFocusInTap inside the click task. */
async function addPopoverButton(page, fields) {
    await page.evaluate(async fields => {
        const { openPopover } = await import('/scripts/sillybunny-action-menu.js');
        document.getElementById('sb-test-popover')?.remove();
        const button = document.createElement('button');
        button.id = 'sb-test-popover';
        button.textContent = 'Open';
        button.style.cssText = 'position:fixed;top:80px;left:20px;z-index:99999;width:120px;height:48px';
        button.addEventListener('click', () => {
            const content = document.createElement('div');
            for (let index = 0; index < fields; index++) {
                const input = document.createElement('input');
                input.type = 'text';
                input.id = `sb-test-popover-field-${index}`;
                input.setAttribute('aria-label', `Field ${index}`);
                content.append(input);
            }
            openPopover({ trigger: button, content, title: 'Prompt', initialFocus: () => content.querySelector('input') });
            window.__sbFocusInTap = document.activeElement?.id || document.activeElement?.localName || '';
        });
        document.body.append(button);
    }, fields);
}
async function nextFrames(page, count) {
    await page.evaluate(async count => {
        for (let frame = 0; frame < count; frame++) await new Promise(requestAnimationFrame);
    }, count);
}

inEngines(() => {
    test.describe('a tap that asks to type focuses the field on a touch device', () => {
        test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

        test('the Search button of a list focuses its field, and opening the page by navigation does not focus a field', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);

            await page.locator('#sb-left-shell-toggle').tap();
            await expect(page.locator('#sb-settings-page')).toBeVisible();
            await openPage(page, 'characters:persona');
            const editor = page.locator('#sb-settings-content');
            const searchToggle = editor.locator('.sb-persona-list-header').getByRole('button', { name: 'Search', exact: true });
            await expect(searchToggle).toBeVisible();
            expect(await page.evaluate(() => document.activeElement?.matches('input, textarea') ?? false)).toBe(false);

            await searchToggle.tap();

            await expect(editor.locator('.sb-persona-search')).toBeFocused();
        });

        test('an input prompt that a tap opens focuses its only field', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await page.evaluate(async () => { window.Popup = (await import('/scripts/popup.js')).Popup; });
            await addPromptButton(page);

            await page.locator('#sb-test-rename').tap();

            const input = page.locator('dialog.popup[open] .popup-input');
            await expect(input).toBeVisible();
            await expect(input).toBeFocused();
            await page.locator('dialog.popup[open] .popup-button-cancel').tap();
            await page.evaluate(() => window.__sbPromptResult);
        });

        test('an input prompt with a second field, and a prompt that a timer opens, keep the keyboard closed', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await page.evaluate(async () => { window.Popup = (await import('/scripts/popup.js')).Popup; });

            // page.evaluate() grants a user activation that lasts a few seconds, so a timer opens the prompt after it has expired.
            await page.evaluate(() => {
                setTimeout(() => { window.__sbTimerPrompt = window.Popup.show.input('Rename', 'New name:', 'Draft'); }, 6000);
            });
            // Playwright's own polling grants an activation too, so nothing may poll the page while the timer runs.
            await page.waitForTimeout(7000);
            const timerInput = page.locator('dialog.popup[open] .popup-input');
            await expect(timerInput).toBeVisible();
            await expect(timerInput).not.toBeFocused();
            await page.locator('dialog.popup[open] .popup-button-cancel').tap();
            await page.evaluate(() => window.__sbTimerPrompt);

            await page.evaluate(() => {
                document.getElementById('sb-test-two-fields')?.remove();
                const button = document.createElement('button');
                button.id = 'sb-test-two-fields';
                button.textContent = 'Two fields';
                button.style.cssText = 'position:fixed;top:80px;left:20px;z-index:99999;width:120px;height:48px';
                button.addEventListener('click', () => {
                    window.__sbTwoFieldPrompt = window.Popup.show.input('Rename', '<input type="text" id="sb-test-second-field">', 'Draft');
                });
                document.body.append(button);
            });
            await page.locator('#sb-test-two-fields').tap();
            const twoFieldInput = page.locator('dialog.popup[open] .popup-input');
            await expect(twoFieldInput).toBeVisible();
            await expect(page.locator('#sb-test-second-field')).toBeVisible();
            await expect(twoFieldInput).not.toBeFocused();
            await page.locator('dialog.popup[open] .popup-button-cancel').tap();
            await page.evaluate(() => window.__sbTwoFieldPrompt);
        });

        test('Add Secret keeps the keyboard closed on touch while Rename Secret focuses and selects its only field', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await page.evaluate(async () => {
                const { Popup } = await import('/scripts/popup.js');
                const { adaptAddSecretOptions, adaptRenameSecretOptions } = await import('/scripts/sillybunny-editor/adapters/secret-key-manager-dialog.js');
                const addBtn = document.createElement('button');
                addBtn.id = 'sb-test-add-secret';
                addBtn.textContent = 'Add Secret';
                addBtn.style.cssText = 'position:fixed;top:80px;left:20px;z-index:99999;width:140px;height:48px';
                addBtn.addEventListener('click', () => {
                    window.__sbAddSecret = Popup.show.input('Add Secret', 'Secret Value', '', {
                        ...adaptAddSecretOptions({ mainLabel: 'Secret Value' }),
                        customInputs: [{ id: 'newSecretLabel', type: 'text', label: 'Label (Optional)' }],
                    });
                });
                const renameBtn = document.createElement('button');
                renameBtn.id = 'sb-test-rename-secret';
                renameBtn.textContent = 'Rename Secret';
                renameBtn.style.cssText = 'position:fixed;top:140px;left:20px;z-index:99999;width:140px;height:48px';
                renameBtn.addEventListener('click', () => {
                    window.__sbRenameSecret = Popup.show.input('Rename Secret', 'Enter new label:', 'Primary', adaptRenameSecretOptions());
                });
                document.body.append(addBtn, renameBtn);
            });

            await page.locator('#sb-test-add-secret').tap();
            const addInput = page.locator('dialog.popup[open] textarea.popup-input');
            await expect(addInput).toBeVisible();
            await expect(page.locator('#newSecretLabel')).toBeVisible();
            await expect(addInput).not.toBeFocused();
            await page.locator('dialog.popup[open] .popup-button-cancel').tap();
            await page.evaluate(() => window.__sbAddSecret);

            await page.locator('#sb-test-rename-secret').tap();
            const renameInput = page.locator('dialog.popup[open] textarea.popup-input');
            await expect(renameInput).toBeVisible();
            await expect(renameInput).toBeFocused();
            expect(await renameInput.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('Primary');
            await page.locator('dialog.popup[open] .popup-button-cancel').tap();
            await page.evaluate(() => window.__sbRenameSecret);
        });
    });

    test.describe('a popover that a tap opens', () => {
        test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

        test('focuses its only field in the task of the tap, so that iOS opens the keyboard', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await addPopoverButton(page, 1);

            await page.locator('#sb-test-popover').tap();

            expect(await page.evaluate(() => window.__sbFocusInTap)).toBe('sb-test-popover-field-0');
            await nextFrames(page, 6);
            await expect(page.locator('#sb-test-popover-field-0')).toBeFocused();
        });

        test('leaves its fields alone when it has two', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await addPopoverButton(page, 2);

            await page.locator('#sb-test-popover').tap();

            await expect(page.locator('#sb-test-popover-field-1')).toBeVisible();
            expect(await page.evaluate(() => window.__sbFocusInTap)).not.toMatch(/^sb-test-popover-field-/);
            // Wait past the opening frame so deferred auto-focus has run before checking that neither field took focus.
            await nextFrames(page, 6);
            await expect(page.locator('#sb-test-popover-field-0')).not.toBeFocused();
            await expect(page.locator('#sb-test-popover-field-1')).not.toBeFocused();
        });
    });

    test.describe('a popover that a tap opens on a tablet', () => {
        // Wide enough for a popover where a phone gets a sheet, and a touch screen all the same.
        test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });

        test('focuses its only field in the task of the tap, and keeps it through the frame that follows', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
            await addPopoverButton(page, 1);

            await page.locator('#sb-test-popover').tap();

            await expect(page.locator('.sb-custom-popover')).toBeVisible();
            await expect(page.locator('.sb-action-sheet:visible')).toHaveCount(0);
            expect(await page.evaluate(() => window.__sbFocusInTap)).toBe('sb-test-popover-field-0');
            await nextFrames(page, 6);
            await expect(page.locator('#sb-test-popover-field-0')).toBeFocused();
        });
    });

    test.describe('a tap on Send keeps the keyboard where it is', () => {
        test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

        test('Send leaves the focus in the textarea, and does not open the keyboard when the textarea has none', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await openPage(page, 'characters:characters');
            const firstCharacter = page.locator('.sb-character-list .ds-entity-row:visible, .sb-character-list .character_select:visible').first();
            await expect(firstCharacter).toBeVisible();
            await page.evaluate(async () => {
                const { eventSource, event_types } = await import('/scripts/events.js');
                window.__sbChatLoaded = new Promise(resolve => eventSource.once(event_types.CHAT_LOADED, resolve));
            });
            await firstCharacter.tap();
            const textarea = page.locator('#send_textarea');
            const send = page.locator('#send_but');
            await expect(textarea).toBeVisible();
            await expect(send).toBeVisible();
            // The composer is visible before the chat has loaded. The end of the load calls focusUiSurface(), which blurs the composer
            // at once and focuses the shell on the next animation frame, so a tap on the textarea before that loses its focus. A frame
            // that is requested after CHAT_LOADED runs after the frame that the load requested.
            await page.evaluate(async () => {
                await window.__sbChatLoaded;
                await new Promise(resolve => requestAnimationFrame(resolve));
            });

            await textarea.tap();
            await expect(textarea).toBeFocused();
            // The test server has no API connection, so Send is aria-disabled and Playwright would wait for it; the tap still reaches it.
            await send.tap({ force: true });
            expect(await activeElementId(page)).toBe('send_textarea');

            await page.evaluate(() => document.activeElement.blur());
            await expect(textarea).not.toBeFocused();
            await send.tap({ force: true });
            await expect(textarea).not.toBeFocused();
        });

        test('a tap on the composer while a chat loads keeps the focus when the load ends', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await openPage(page, 'characters:characters');
            const firstCharacter = page.locator('.sb-character-list .ds-entity-row:visible, .sb-character-list .character_select:visible').first();
            await expect(firstCharacter).toBeVisible();

            // The chat request is held, so the tap on the composer lands in the middle of the load, after it has begun.
            let chatRequested;
            const chatRequestSeen = new Promise(resolve => { chatRequested = resolve; });
            let releaseChat;
            const chatHeld = new Promise(resolve => { releaseChat = resolve; });
            await page.route('**/api/chats/get', async route => {
                chatRequested();
                await chatHeld;
                await route.fallback();
            });
            await page.evaluate(async () => {
                const { eventSource, event_types } = await import('/scripts/events.js');
                window.__sbChatLoaded = new Promise(resolve => eventSource.once(event_types.CHAT_LOADED, resolve));
            });

            await firstCharacter.tap();
            await chatRequestSeen;
            const textarea = page.locator('#send_textarea');
            await textarea.tap();
            await expect(textarea).toBeFocused();

            releaseChat();
            await page.evaluate(async () => {
                await window.__sbChatLoaded;
                // The load requests its focus frame before it emits CHAT_LOADED, and a frame requested afterwards runs after it.
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });

            await expect(textarea).toBeFocused();
        });

        test('Send of the Conversation composer leaves the focus in its textarea', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await openPage(page, 'characters:characters');
            const firstCharacter = page.locator('.sb-character-list .ds-entity-row:visible, .sb-character-list .character_select:visible').first();
            await expect(firstCharacter).toBeVisible();
            await firstCharacter.tap();
            await expect(page.locator('#send_textarea')).toBeVisible();
            await page.locator('#sb-mode-toggle').tap();
            const conversationOption = page.locator('.sb-mode-menu-item').filter({ hasText: /Conversation/i });
            await expect(conversationOption).toBeVisible();
            await conversationOption.tap();
            const input = page.locator('#sb_conversation_input');
            const send = page.locator('#sb_conversation_send');
            await expect(input).toBeVisible({ timeout: 20000 });
            await expect(send).toBeVisible();

            // The test server has no API connection, which keeps Send disabled, and a disabled button gets no mouse events.
            const enableSend = () => send.evaluate(button => { button.disabled = false; });

            await input.tap();
            await expect(input).toBeFocused();
            await enableSend();
            await send.tap();
            expect(await activeElementId(page)).toBe('sb_conversation_input');

            await page.evaluate(() => document.activeElement.blur());
            await enableSend();
            await send.tap();
            await expect(input).not.toBeFocused();
        });
    });

    test.describe('a fine pointer is unchanged', () => {
        test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

        test('an input prompt still focuses its field', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await page.evaluate(async () => { window.Popup = (await import('/scripts/popup.js')).Popup; });
            await addPromptButton(page);

            await page.locator('#sb-test-rename').click();

            await expect(page.locator('dialog.popup[open] .popup-input')).toBeFocused();
            await page.locator('dialog.popup[open] .popup-button-cancel').click();
            await page.evaluate(() => window.__sbPromptResult);
        });
    });

    test.describe('key and URL fields ask for a plain keyboard', () => {
        test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

        test('a key field gets the hints when it first takes the focus, and a name field does not', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await page.evaluate(() => {
                ['api_key_probe', 'probe_endpoint_url', 'probe_character_name'].forEach((id, index) => {
                    const input = document.createElement('input');
                    input.type = 'text';
                    input.id = id;
                    input.style.cssText = `position:fixed;top:${80 + index * 60}px;left:20px;z-index:99999;width:200px;height:40px`;
                    document.body.append(input);
                });
            });
            const hints = id => page.evaluate(inputId => {
                const input = document.getElementById(inputId);
                return ['autocapitalize', 'autocorrect', 'spellcheck'].map(name => input.getAttribute(name));
            }, id);

            expect(await hints('api_key_probe')).toEqual([null, null, null]);
            await page.locator('#api_key_probe').tap();
            expect(await hints('api_key_probe')).toEqual(['none', 'off', 'false']);

            await page.locator('#probe_endpoint_url').tap();
            expect(await hints('probe_endpoint_url')).toEqual(['none', 'off', 'false']);

            await page.locator('#probe_character_name').tap();
            expect(await hints('probe_character_name')).toEqual([null, null, null]);
        });
    });
});
