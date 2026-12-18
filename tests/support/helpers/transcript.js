import { expect } from '@playwright/test';
import { alternatingMessages, resetConversations, seedConversation, uniquePersona } from './conversation-seed.js';
import { fetchJsonOrSkip } from './route-fetch.js';
import { themeSettings } from './theme-stub.js';
import { applyWelcomeSettings } from './welcome-dialog.js';
import { bootApp } from '../app/boot.js';

/*
 * The chat transcript of roleplay (`#chat`) and of Conversation mode (`#sb_conversation_timeline`) with a fixed set of messages, and
 * the reads that the transcript specs share. A message that has reasoning, one that has swipes, one that has a link and one that is
 * taller than a phone screen are in the set, because each of them has a key of its own.
 */

export const VIEWPORTS = Object.freeze({
    desktop: { viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false },
    phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
});

/** How many messages roleplay draws: the last hundred, or at most two hundred when the setting is raised (`normalizeChatRenderWindowSize`). */
export const ROLEPLAY_WINDOW_DEFAULT = 100;
export const ROLEPLAY_WINDOW_MAX = 200;

const LONG_TEXT = Array.from({ length: 14 }, (_, index) => `Paragraph ${index + 1}. The lantern swung over the quay while the tide came in, and the old harbour master read out the names of the ships that had not come home, one at a time, in no hurry at all.`).join('\n\n');

/** The messages of the fixture chat, oldest first. Index 2 has reasoning and swipes, 4 is taller than the view, 6 has a link. */
export const FIXTURE_CHAT = Object.freeze([
    { who: 'char', mes: 'The harbour is quiet tonight. Come in out of the rain.' },
    { who: 'user', mes: 'I will. Is the lamp still lit?' },
    { who: 'char', mes: 'It is. I kept it burning.', reasoning: 'The visitor asks about the lamp. Keep the answer short and warm.', swipes: ['It is.', 'It is. I kept it burning.'] },
    { who: 'user', mes: 'Good. Tell me about the ships.' },
    { who: 'char', mes: LONG_TEXT },
    { who: 'user', mes: 'That is a long list.' },
    { who: 'char', mes: 'Read the [harbour records](https://example.com/records) if you want the rest.' },
    { who: 'user', mes: 'Maybe later.' },
    { who: 'char', mes: 'As you like.' },
    { who: 'user', mes: 'One more thing.' },
    { who: 'char', mes: 'Yes?' },
    { who: 'user', mes: 'Thank you.' },
]);

/** `count` short messages, alternating, for the specs that need many. */
export function manyMessages(count) {
    return Array.from({ length: count }, (_, index) => ({ who: index % 2 ? 'user' : 'char', mes: `Message number ${index}` }));
}

/** What each transcript form is made of, for specs that run the same steps on both. */
export const FORMS = Object.freeze({
    roleplay: {
        name: 'roleplay',
        container: '#chat',
        item: '#chat > .mes[mesid]',
        composer: '#send_textarea',
        open: openRoleplayTranscript,
    },
    conversation: {
        name: 'conversation',
        container: '#sb_conversation_timeline',
        item: '#sb_conversation_timeline > .sb-conversation-message[data-message-id]',
        composer: '#sb_conversation_input',
        open: openConversationTranscript,
    },
});

async function routes(page, baseURL) {
    const origin = new URL(baseURL).origin;
    let settingsVersion = Date.now();
    await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/extensions/discover') {
            const extensions = await fetchJsonOrSkip(route);
            if (!extensions) return;
            return route.fulfill({ json: extensions.filter(extension => !extension.name.startsWith('third-party/')) });
        }
        if (url.pathname === '/api/settings/save') return route.fulfill({ json: { version: ++settingsVersion } });
        if (url.pathname === '/api/chats/save') return route.fulfill({ json: {} });
        return route.fallback();
    });
}

async function scrollToEnd(page, selector) {
    await expect.poll(async () => page.evaluate((target) => {
        const element = document.querySelector(target);
        element.scrollTop = element.scrollHeight;
        return Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop) < 2;
    }, selector)).toBe(true);
}

/**
 * Opens a roleplay chat with `messages`, scrolled to its end.
 * @param {import('@playwright/test').Page} page
 * @param {string} baseURL
 * @param {{ theme?: 'Libadwaita Dark'|'Libadwaita Light', messages?: readonly object[], renderAll?: boolean }} [options]
 *   `renderAll` makes the chat draw as many messages as it ever does (200) instead of the last hundred.
 */
export async function openRoleplayTranscript(page, baseURL, { theme = 'Libadwaita Dark', messages = FIXTURE_CHAT, renderAll = false } = {}) {
    await routes(page, baseURL);
    await bootApp(page, {
        writes: 'real',
        settings: (settings, answer) => {
            themeSettings(theme)(settings, answer);
            if (renderAll) settings.power_user.chat_truncation = 10_000;
        },
    });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));
    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();
        if (!context.characters.length) await context.getCharacters();
        const id = context.characters.findIndex(character => /Seraphina/.test(character?.name ?? ''));
        await context.selectCharacterById(id, { switchMenu: false });
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    });
    await page.evaluate(async (items) => {
        const context = window.SillyTavern.getContext();
        context.chat.length = 0;
        document.querySelector('#chat').replaceChildren();
        for (const [index, item] of items.entries()) {
            const at = new Date(Date.UTC(2026, 8, 30, 12, index % 60, Math.floor(index / 60))).toISOString();
            const message = { name: item.who === 'user' ? 'Tester' : 'Seraphina', is_user: item.who === 'user', is_system: false, send_date: at, mes: item.mes, extra: {} };
            if (item.reasoning) message.extra.reasoning = item.reasoning;
            if (item.swipes) {
                message.swipes = item.swipes;
                message.swipe_id = item.swipes.length - 1;
                message.swipe_info = item.swipes.map(() => ({ send_date: at, extra: {} }));
            }
            context.chat.push(message);
        }
        await context.printMessages();
    }, messages);
    await expect(page.locator('#chat > .mes[mesid]')).toHaveCount(Math.min(messages.length, renderAll ? ROLEPLAY_WINDOW_MAX : ROLEPLAY_WINDOW_DEFAULT));
    await scrollToEnd(page, '#chat');
    await expect(page.locator('#chat > .mes[tabindex="0"]')).toHaveCount(1);
    // The Tab stop is on the newest message once the whole chat has been drawn, and a chat drawn in several frames moves it there late.
    await expect(page.locator('#chat > .mes[mesid]').last()).toHaveAttribute('tabindex', '0');
    // getChat() focuses the composer once, a fixed time after the chat loaded, unless a touch device or a text field holds the focus.
    // A Tab or Shift+Tab that left the composer before that moment is undone by it, so the walk would start again from the composer.
    const takesFocus = await page.evaluate(async () => !(await import('/scripts/sillybunny-editor/touch-focus.js')).avoidsAutoTextFocus());
    if (takesFocus) await expect(page.locator('#send_textarea')).toBeFocused();
}

/**
 * Opens a Conversation with `messages` (their text; the speaker alternates), scrolled to its end.
 * @param {import('@playwright/test').Page} page
 * @param {string} baseURL
 * @param {{ theme?: 'Libadwaita Dark'|'Libadwaita Light', messages?: readonly { mes: string }[], pins?: readonly number[] }} [options]
 *   `pins` lists the places (0-based) of messages that are pinned, each with the line "You pinned a message." after it.
 */
export async function openConversationTranscript(page, baseURL, { theme = 'Libadwaita Dark', messages = FIXTURE_CHAT, pins = [] } = {}) {
    const persona = uniquePersona();
    await routes(page, baseURL);
    await bootApp(page, {
        writes: 'real',
        settings: (settings, answer) => {
            themeSettings(theme)(settings, answer);
            settings.firstRun = false;
            applyWelcomeSettings(settings);
            settings.user_avatar = persona;
            settings.power_user.auto_connect = false;
            answer.request_compression = { ...answer.request_compression, enabled: false };
        },
    });
    const avatar = await page.evaluate(() => {
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
        const character = window.SillyTavern.getContext().characters.find(entry => /Seraphina/.test(entry?.name ?? ''));
        if (!character?.avatar) throw new Error('No bundled Conversation character found.');
        return character.avatar;
    });
    await resetConversations(page);
    await seedConversation(page, {
        avatar,
        replace: true,
        chats: [{
            messages: alternatingMessages(messages.map(item => item.mes), { character: 'Seraphina', user: 'Tester' }).map((message, index) => (
                pins.includes(index) ? { ...message, extra: { conversation_pinned: true, conversation_pinned_at: message.created_at + 30_000 } } : message
            )),
        }],
    });
    await page.evaluate(async () => {
        const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
        const { stopConversationAutoWorker } = await import('/scripts/sillybunny-conversation/auto-engine.js');
        const { ensureConversationChatLoaded } = await import('/scripts/sillybunny-conversation/conversation-store.js');
        const { renderConversationTimeline } = await import('/scripts/sillybunny-conversation/timeline-render.js');
        const character = window.SillyTavern.getContext().characters.find(entry => /Seraphina/.test(entry?.name ?? ''));
        await openConversationWorkspaceForAvatar(character.avatar, { showToast: false });
        await ensureConversationChatLoaded(character.avatar);
        stopConversationAutoWorker();
        renderConversationTimeline();
    });
    await expect(page.locator('#sb_conversation_timeline > .sb-conversation-message')).toHaveCount(messages.length);
    await expect(page.locator('#sb_conversation_timeline > .sb-conversation-event')).toHaveCount(pins.length);
    await scrollToEnd(page, '#sb_conversation_timeline');
    await expect(page.locator('#sb_conversation_timeline > .sb-conversation-message[tabindex="0"]')).toHaveCount(1);
}

/** Where focus is, as a short string: a message by its place, any other element by its name. */
export function describeFocus(page) {
    return page.evaluate(() => {
        const element = document.activeElement;
        if (!element || element === document.body) return 'body';
        if (element.getAttribute('role') === 'article') {
            return `message ${element.getAttribute('aria-posinset')} of ${element.getAttribute('aria-setsize')}`;
        }
        const inside = element.closest('[role="article"]');
        const name = element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent?.trim().slice(0, 30) || element.id;
        return `${inside ? `message ${inside.getAttribute('aria-posinset')}: ` : ''}${name}`;
    });
}

/**
 * Presses Shift+Tab from the composer until focus is inside the transcript, then Escape if it is on a control of the current
 * message, which goes up to the message. Returns how many Shift+Tab presses that took.
 */
export async function focusTranscriptFromComposer(page, form) {
    await page.locator(form.composer).focus();
    let presses = 0;
    for (; presses < 25; presses++) {
        await page.keyboard.press('Shift+Tab');
        if (await page.evaluate(selector => Boolean(document.activeElement?.closest(selector)), form.container)) break;
    }
    expect(presses, 'Shift+Tab reaches the transcript').toBeLessThan(25);
    if (await page.evaluate(() => document.activeElement?.getAttribute('role') !== 'article')) {
        await page.keyboard.press('Escape');
    }
    await expect(page.locator(`${form.item}[tabindex="0"]`)).toBeFocused();
    return presses + 1;
}

/** The place (`aria-posinset`) of the focused message, or 0. */
export const focusedPlace = page => page.evaluate(() => Number(document.activeElement?.getAttribute?.('role') === 'article' ? document.activeElement.getAttribute('aria-posinset') : 0));

/**
 * Tab presses from a point before the transcript to the composer, and the elements of the transcript that took a stop.
 * @returns {Promise<{ untilComposer: number, inTranscript: string[] }>}
 */
export async function walkTabStops(page, form) {
    await page.evaluate(() => {
        document.activeElement?.blur?.();
        const sentinel = document.createElement('button');
        sentinel.id = 'transcript-walk-start';
        sentinel.setAttribute('aria-hidden', 'true');
        sentinel.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0';
        document.body.prepend(sentinel);
        sentinel.focus();
    });
    const inTranscript = [];
    let presses = 0;
    for (; presses < 600; presses++) {
        await page.keyboard.press('Tab');
        const state = await page.evaluate(({ container, composer }) => {
            const element = document.activeElement;
            return {
                done: Boolean(element?.matches(composer)),
                inside: Boolean(element?.closest(container)),
                what: `${element?.getAttribute('role') ?? element?.tagName.toLowerCase()}:${element?.getAttribute('aria-label') ?? element?.getAttribute('title') ?? ''}`,
                item: element?.closest('[role="article"]')?.getAttribute('aria-posinset') ?? null,
            };
        }, { container: form.container, composer: form.composer });
        if (state.inside) inTranscript.push(`${state.item ?? '-'}|${state.what}`);
        if (state.done) break;
    }
    await page.evaluate(() => document.getElementById('transcript-walk-start')?.remove());
    return { untilComposer: presses + 1, inTranscript };
}
