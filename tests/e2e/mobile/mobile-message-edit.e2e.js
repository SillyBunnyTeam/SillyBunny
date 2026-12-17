import { expect, test } from '@playwright/test';
import { resetConversations, seedConversation, uniquePersona } from '../../support/helpers/conversation-seed.js';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';
import { bootApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

async function bootTouchPage(page, baseURL, { persona = null, allowConversationRoutes = false } = {}) {
    const origin = new URL(baseURL).origin;
    const readEndpoints = new Set([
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
            return route.fulfill({ json: extensions.filter(ext => !ext.name.startsWith('third-party/')) });
        }
        if (url.pathname.startsWith('/api/backends/')) {
            return route.fulfill({ json: { data: [] } });
        }
        if (allowConversationRoutes) {
            if (readEndpoints.has(url.pathname) || url.pathname.startsWith('/api/tokenizers/') || url.pathname.startsWith('/api/sillybunny-conversation/')) {
                return route.fallback();
            }
            if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) {
                return route.fulfill({ json: {} });
            }
        }
        return route.fallback();
    });

    await bootApp(page, {
        writes: 'stubbed',
        settings: (settings, answer) => {
            if (persona) settings.user_avatar = persona;
            settings.power_user.auto_connect = false;
            settings.power_user.auto_save_msg_edits = false;
            answer.request_compression = { ...answer.request_compression, enabled: false };
        },
    });
    await page.evaluate(() => {
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    });
}

async function seedRoleplayChat(page, messages) {
    await page.evaluate(async (entries) => {
        const ctx = window.SillyTavern.getContext();
        if (!ctx.characters.length) await ctx.getCharacters();
        const idx = ctx.characters.findIndex(c => /Seraphina/.test(c?.name ?? c?.data?.name ?? ''));
        await ctx.selectCharacterById(idx >= 0 ? idx : 0, { switchMenu: false });
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
        ctx.chat.length = 0;
        for (const entry of entries) {
            ctx.chat.push({
                name: entry.name ?? (entry.is_user ? 'You' : 'Seraphina'),
                is_user: Boolean(entry.is_user),
                is_system: false,
                send_date: new Date().toISOString(),
                mes: entry.mes,
                extra: entry.extra ?? {},
            });
        }
        await ctx.redisplayChat({ startIndex: 0, fade: false });
        ctx.scrollChatToBottom({ force: true });
    }, messages);
    await expect(page.locator(`#chat .mes[mesid="${messages.length - 1}"]`)).toBeVisible();
}

async function setSimulatedKeyboardInset(page, insetPx) {
    await page.evaluate(async (px) => {
        const { setHostKeyboardInset } = await import('/scripts/viewport-coordinator.js');
        setHostKeyboardInset(px);
    }, insetPx);
}

async function readRoleplayEditGeometry(page, mesId, keyboardInset) {
    return page.evaluate(({ id, inset }) => {
        const chat = document.getElementById('chat');
        const mes = document.querySelector(`#chat .mes[mesid="${id}"]`);
        const header = mes?.querySelector('.ch_name');
        const textarea = document.getElementById('curEditTextarea');
        const formSheld = document.getElementById('form_sheld');
        const rect = el => {
            if (!el) return null;
            const { top, bottom, left, right, height, width } = el.getBoundingClientRect();
            return { top, bottom, left, right, height, width };
        };
        return {
            chatScrollTop: chat?.scrollTop ?? 0,
            chatRect: rect(chat),
            headerRect: rect(header),
            textareaRect: rect(textarea),
            textareaFocused: document.activeElement === textarea,
            textareaScrollTop: textarea?.scrollTop ?? 0,
            textareaMaxScrollTop: textarea ? Math.max(0, textarea.scrollHeight - textarea.clientHeight) : 0,
            formSheldDisplay: formSheld ? getComputedStyle(formSheld).display : null,
            visibleBottom: window.innerHeight - inset,
        };
    }, { id: mesId, inset: keyboardInset });
}

// The engines differ in when `content-visibility: auto` renders a skipped message (WebKit and Firefox only once it is inside
// the viewport) and in how the viewport follows a message that grows, so an anchor that holds in Chromium can move the view
// in another engine.
inEngines(() => {
    test.describe('mobile inline message editing', () => {
        test.use({
            viewport: { width: 390, height: 844 },
            hasTouch: true,
            isMobile: true,
            userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
        });

        test('frames short and long Roleplay message edits above the keyboard, hides the composer, and respects manual scroll', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);

            const longReply = Array.from(
                { length: 10 },
                (_, i) => `Paragraph ${i + 1}: Lantern light spilled across the cobblestones while the harbor bell echoed through the mist.`,
            ).join('\n\n');

            const messages = [
                ...Array.from({ length: 6 }, (_, i) => ({
                    is_user: i % 2 === 1,
                    mes: `Earlier turn #${i}: Setting the scene in the square.`,
                })),
                { is_user: false, mes: longReply },
                { is_user: true, mes: 'Short final message right at the bottom.' },
            ];
            await seedRoleplayChat(page, messages);

            // 1. Short message at the very bottom: tap Edit, then keyboard rises 340px.
            await page.locator('#chat .mes[mesid="7"] .mes_edit').tap();
            await expect(page.locator('#curEditTextarea')).toBeFocused();
            await setSimulatedKeyboardInset(page, 340);

            await expect.poll(async () => {
                const g = await readRoleplayEditGeometry(page, 7, 340);
                return g.formSheldDisplay === 'none'
                && g.headerRect.top >= g.chatRect.top - 1
                && g.textareaRect.bottom <= g.chatRect.bottom + 1
                && g.textareaRect.bottom <= g.visibleBottom + 1;
            }, { timeout: 5000 }).toBe(true);

            const shortGeo = await readRoleplayEditGeometry(page, 7, 340);
            expect(shortGeo.textareaFocused).toBe(true);
            expect(shortGeo.formSheldDisplay).toBe('none');
            expect(shortGeo.headerRect.top).toBeGreaterThanOrEqual(shortGeo.chatRect.top - 1);
            expect(shortGeo.textareaRect.bottom).toBeLessThanOrEqual(shortGeo.visibleBottom + 1);

            // Confirm restores #form_sheld and persists text.
            await page.locator('#curEditTextarea').fill('Updated short reply.');
            await page.locator('#chat .mes[mesid="7"] .mes_edit_done').tap();
            await setSimulatedKeyboardInset(page, 0);
            await expect(page.locator('#curEditTextarea')).toHaveCount(0);
            await expect(page.locator('#form_sheld')).toBeVisible();
            await expect(page.locator('#chat .mes[mesid="7"] .mes_text')).toContainText('Updated short reply.');

            // 2. Long message: capped inside #chat above keyboard, header + textarea both visible, end caret visible.
            await page.locator('#chat .mes[mesid="6"] .mes_edit').tap();
            await expect(page.locator('#curEditTextarea')).toBeFocused();
            await setSimulatedKeyboardInset(page, 340);

            await expect.poll(async () => {
                const g = await readRoleplayEditGeometry(page, 6, 340);
                return g.formSheldDisplay === 'none'
                && g.headerRect.top >= g.chatRect.top - 1
                && g.textareaRect.bottom <= g.chatRect.bottom + 1
                && g.textareaRect.bottom <= g.visibleBottom + 1
                && g.textareaMaxScrollTop > 50
                && g.textareaScrollTop >= g.textareaMaxScrollTop - 24;
            }, { timeout: 5000 }).toBe(true);

            const longGeo = await readRoleplayEditGeometry(page, 6, 340);
            expect(longGeo.textareaRect.height).toBeLessThan(longGeo.chatRect.height);
            expect(longGeo.headerRect.top).toBeGreaterThanOrEqual(longGeo.chatRect.top - 1);
            expect(longGeo.textareaRect.bottom).toBeLessThanOrEqual(longGeo.visibleBottom + 1);

            // User manually touch-scrolls #chat up to read earlier messages: must NOT yank back.
            const scrolledUpTop = await page.evaluate(async () => {
                const chat = document.getElementById('chat');
                await new Promise(resolve => setTimeout(resolve, 160));
                chat.dispatchEvent(new Event('touchstart'));
                chat.dispatchEvent(new Event('touchmove'));
                chat.scrollTop = 40;
                chat.dispatchEvent(new Event('scroll'));
                chat.dispatchEvent(new Event('touchend'));
                return chat.scrollTop;
            });
            await setSimulatedKeyboardInset(page, 336);
            await expect.poll(() => page.evaluate(() => document.getElementById('chat').scrollTop), { timeout: 2000 }).toBeLessThanOrEqual(scrolledUpTop + 10);

            await page.locator('#chat .mes[mesid="6"] .mes_edit_cancel').tap();
            await setSimulatedKeyboardInset(page, 0);
            await expect(page.locator('#form_sheld')).toBeVisible();
        });

        test('handles standalone and dual reasoning edit and Android Back dirty/clean/auto-save flows', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);

            const messages = [
                ...Array.from({ length: 5 }, (_, i) => ({
                    is_user: i % 2 === 1,
                    mes: `Context turn #${i}: Walking toward the observatory doors.`,
                })),
                {
                    is_user: false,
                    mes: 'The brass telescope turned slowly toward the crescent moon.',
                    extra: {
                        reasoning: 'First, recall the observatory layout and keep the tone calm and atmospheric.',
                    },
                },
            ];
            await seedRoleplayChat(page, messages);

            // Open reasoning block on message 5 and edit reasoning standalone.
            await page.evaluate(() => {
                const details = document.querySelector('#chat .mes[mesid="5"] .mes_reasoning_details');
                if (details) details.setAttribute('open', '');
            });
            await page.locator('#chat .mes[mesid="5"] .mes_reasoning_edit').tap();
            await expect(page.locator('#chat .mes[mesid="5"] .reasoning_edit_textarea')).toBeVisible();
            await setSimulatedKeyboardInset(page, 340);

            await expect.poll(async () => page.evaluate(() => {
                const chat = document.getElementById('chat');
                const ta = document.querySelector('#chat .mes[mesid="5"] .reasoning_edit_textarea');
                const formSheld = document.getElementById('form_sheld');
                if (!chat || !ta || !formSheld) return false;
                const c = chat.getBoundingClientRect();
                const r = ta.getBoundingClientRect();
                return getComputedStyle(formSheld).display === 'none'
                && r.top >= c.top - 1
                && r.bottom <= c.bottom + 1;
            }), { timeout: 5000 }).toBe(true);

            // Android Back on clean reasoning edit cancels immediately without focusing #send_textarea.
            expect(await page.evaluate(() => window.SillyBunnyShell.hasBackTarget())).toBe(true);
            expect(await page.evaluate(() => window.SillyBunnyShell.handleBackGesture())).toBe(true);
            await expect(page.locator('#chat .mes[mesid="5"] .reasoning_edit_textarea')).toHaveCount(0);
            await setSimulatedKeyboardInset(page, 0);
            await expect(page.locator('#form_sheld')).toBeVisible();
            await expect(page.locator('#send_textarea')).not.toBeFocused();

            // Dual edit (open reasoning + message edit simultaneously) sets dual attribute and caps both.
            await page.evaluate(() => {
                const details = document.querySelector('#chat .mes[mesid="5"] .mes_reasoning_details');
                if (details) details.setAttribute('open', '');
            });
            await page.locator('#chat .mes[mesid="5"] .mes_edit').tap();
            await expect(page.locator('#curEditTextarea')).toBeVisible();
            await expect(page.locator('#chat .mes[mesid="5"] .reasoning_edit_textarea')).toBeVisible();
            await expect(page.locator('#sheld')).toHaveAttribute('data-sb-message-editing-dual', 'true');

            // Clean message edit: Android Back cancels immediately without prompt and without focusing composer.
            expect(await page.evaluate(() => window.SillyBunnyShell.handleBackGesture())).toBe(true);
            await expect(page.locator('#curEditTextarea')).toHaveCount(0);
            await expect(page.locator('#send_textarea')).not.toBeFocused();
            await expect(page.locator('#form_sheld')).toBeVisible();

            // Dirty message edit: Android Back prompts "Discard Unsaved Changes?"; second Back closes dialog only.
            await page.locator('#chat .mes[mesid="5"] .mes_edit').tap();
            await page.locator('#curEditTextarea').fill('Unsaved modified text.');
            expect(await page.evaluate(() => window.SillyBunnyShell.handleBackGesture())).toBe(true);
            const confirmDialog = page.locator('dialog[open]').last();
            await expect(confirmDialog).toContainText('Discard Unsaved Changes?');

            // Back while confirm dialog is open dismisses dialog and keeps editor intact.
            expect(await page.evaluate(() => window.SillyBunnyShell.handleBackGesture())).toBe(true);
            await expect(confirmDialog).toBeHidden();
            await expect(page.locator('#curEditTextarea')).toHaveValue('Unsaved modified text.');

            // Back again -> tap Discard -> cancels edit cleanly without focusing #send_textarea.
            expect(await page.evaluate(() => window.SillyBunnyShell.handleBackGesture())).toBe(true);
            await expect(page.locator('dialog[open]').last()).toContainText('Discard Unsaved Changes?');
            await page.locator('dialog[open]').last().getByRole('button', { name: 'Discard', exact: true }).tap();
            await expect(page.locator('#curEditTextarea')).toHaveCount(0);
            await expect(page.locator('#send_textarea')).not.toBeFocused();
            await expect(page.locator('#chat .mes[mesid="5"] .mes_text')).toContainText('crescent moon');

            // Auto-save edits enabled: Android Back saves and closes without confirmation or composer focus.
            await page.evaluate(async () => {
                const { power_user } = await import('/scripts/power-user.js');
                power_user.auto_save_msg_edits = true;
            });
            await page.locator('#chat .mes[mesid="5"] .mes_edit').tap();
            await page.locator('#curEditTextarea').fill('Auto-saved on Android Back.');
            expect(await page.evaluate(() => window.SillyBunnyShell.handleBackGesture())).toBe(true);
            await expect(page.locator('#curEditTextarea')).toHaveCount(0);
            await expect(page.locator('#chat .mes[mesid="5"] .mes_text')).toContainText('Auto-saved on Android Back.');
            await expect(page.locator('#send_textarea')).not.toBeFocused();
        });

        test('frames Conversation mode inline edit above the keyboard, hides its composer, and supports Android Back discard guard', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            const persona = uniquePersona();
            await bootTouchPage(page, baseURL, { persona, allowConversationRoutes: true });

            const avatar = await page.evaluate(() => {
                const character = window.SillyTavern.getContext().characters.find(entry => /Seraphina/.test(entry?.name ?? ''));
                if (!character?.avatar) throw new Error('No bundled Conversation character found.');
                return character.avatar;
            });
            await resetConversations(page);
            await seedConversation(page, { avatar });

            await page.evaluate(async () => {
                const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
                const { stopConversationAutoWorker } = await import('/scripts/sillybunny-conversation/auto-engine.js');
                const { appendConversationChatMessage, ensureConversationChatLoaded } = await import('/scripts/sillybunny-conversation/conversation-store.js');
                const { renderConversationTimeline } = await import('/scripts/sillybunny-conversation/timeline-render.js');
                const character = window.SillyTavern.getContext().characters.find(entry => /Seraphina/.test(entry?.name ?? ''));
                await openConversationWorkspaceForAvatar(character.avatar, { showToast: false });
                await ensureConversationChatLoaded(character.avatar);
                stopConversationAutoWorker();
                for (let i = 0; i < 8; i++) {
                    appendConversationChatMessage(character.avatar, {
                        role: i % 2 === 0 ? 'assistant' : 'user',
                        name: i % 2 === 0 ? 'Seraphina' : 'You',
                        mes: i === 7
                            ? 'Final DM message at the bottom of the mobile conversation timeline.'
                            : `Earlier DM message #${i} filling up the timeline height before the final message.`,
                        extra: {},
                    });
                }
                renderConversationTimeline();
                const timeline = document.querySelector('.sb-conversation-timeline');
                if (timeline) timeline.scrollTop = timeline.scrollHeight;
            });

            const lastMessage = page.locator('.sb-conversation-message').last();
            await expect(lastMessage).toBeVisible();
            await lastMessage.locator('.sb-conversation-mobile-menu-trigger').tap();
            await page.getByRole('menu', { name: 'Message Actions' }).getByRole('menuitem', { name: 'Edit Conversation Message', exact: true }).tap();

            const convTextarea = lastMessage.locator('.sb-conversation-message-edit-textarea');
            await expect(convTextarea).toBeFocused();
            await setSimulatedKeyboardInset(page, 340);

            await expect.poll(async () => page.evaluate(() => {
                const timeline = document.querySelector('.sb-conversation-timeline');
                const composer = document.querySelector('.sb-conversation-composer');
                const ta = document.querySelector('.sb-conversation-message.is-editing .sb-conversation-message-edit-textarea');
                const btns = document.querySelector('.sb-conversation-message.is-editing .sb-conversation-message-edit-buttons');
                if (!timeline || !composer || !ta || !btns) return false;
                const tRect = timeline.getBoundingClientRect();
                const taRect = ta.getBoundingClientRect();
                const btnRect = btns.getBoundingClientRect();
                return getComputedStyle(composer).display === 'none'
                && taRect.top >= tRect.top - 1
                && btnRect.bottom <= tRect.bottom + 1
                && btnRect.bottom <= window.innerHeight - 340 + 1;
            }), { timeout: 5000 }).toBe(true);

            // Android Back on modified Conversation edit triggers the existing Discard confirmation.
            await convTextarea.fill('Modified Conversation DM draft.');
            expect(await page.evaluate(() => window.SillyBunnyShell.handleBackGesture())).toBe(true);
            const discardDialog = page.locator('dialog[open]').last();
            await expect(discardDialog).toContainText('Discard Unsaved Changes?');
            await discardDialog.getByRole('button', { name: 'Discard', exact: true }).tap();

            await setSimulatedKeyboardInset(page, 0);
            await expect(convTextarea).toHaveCount(0);
            await expect(page.locator('.sb-conversation-composer')).toBeVisible();
        });
    });

    test.describe('desktop inline message editing parity', () => {
        test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

        test('keeps #form_sheld visible and desktop sizing untouched when editing a message', async ({ page, baseURL }) => {
            test.setTimeout(120000);
            await bootTouchPage(page, baseURL);
            await seedRoleplayChat(page, [
                { is_user: false, mes: 'Opening scene in the courtyard.' },
                { is_user: true, mes: 'Desktop reply to edit.' },
            ]);

            await page.locator('#chat .mes[mesid="1"] .mes_edit').click();
            await expect(page.locator('#curEditTextarea')).toBeFocused();
            await expect(page.locator('#form_sheld')).toBeVisible();
            await page.locator('#curEditTextarea').fill('Edited on desktop.');
            await page.locator('#chat .mes[mesid="1"] .mes_edit_done').click();
            await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toContainText('Edited on desktop.');
        });
    });
});
