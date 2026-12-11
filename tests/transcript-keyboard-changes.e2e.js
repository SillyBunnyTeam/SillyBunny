import { expect, test } from '@playwright/test';
import { FIXTURE_CHAT, FORMS, focusTranscriptFromComposer, focusedPlace, manyMessages } from './helpers/transcript.js';
import { inEngines } from './support/engines.js';

/*
 * What the transcript does while the chat changes under a focused message: a reply that streams in, a message that arrives,
 * one that is removed, older messages that load, a reasoning block that opens (DESIGN.md, Chat Transcript).
 */

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

const roleplay = FORMS.roleplay;
const conversation = FORMS.conversation;
const LAST = FIXTURE_CHAT.length;

inEngines(() => {
    test.describe('roleplay', () => {
        test('Right and Left open and close reasoning and do not swipe the last message', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await roleplay.open(page, baseURL);
            await page.evaluate(() => {
                window.__swipeClicks = 0;
                document.addEventListener('click', (event) => {
                    if (event.target instanceof Element && event.target.closest('.swipe_left, .swipe_right')) window.__swipeClicks++;
                }, true);
            });
            await focusTranscriptFromComposer(page, roleplay);
            await page.keyboard.press('ArrowLeft');
            await page.keyboard.press('ArrowRight');
            expect(await page.evaluate(() => window.__swipeClicks)).toBe(0);

            await page.keyboard.press('Home');
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('ArrowDown');
            await expect.poll(() => focusedPlace(page)).toBe(3);
            const details = page.locator('#chat > .mes[mesid="2"] details.mes_reasoning_details');
            await expect(details).not.toHaveJSProperty('open', true);
            await page.keyboard.press('ArrowRight');
            await expect(details).toHaveJSProperty('open', true);
            await page.keyboard.press('ArrowLeft');
            await expect(details).toHaveJSProperty('open', false);
            expect(await page.evaluate(() => window.__swipeClicks)).toBe(0);
        });

        test('the menu of the last message lists Edit and the two swipe moves, which press the arrows', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            const messages = [{ who: 'user', mes: 'Hello.' }, { who: 'char', mes: 'Hello again.', swipes: ['Hello.', 'Hello again.'] }];
            await roleplay.open(page, baseURL, { messages });
            await focusTranscriptFromComposer(page, roleplay);
            await expect.poll(() => focusedPlace(page)).toBe(2);
            await page.keyboard.press('ContextMenu');
            const menu = page.getByRole('menu', { name: 'Message Actions' });
            await expect(menu.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
            await expect(menu.getByRole('menuitem', { name: 'Previous Swipe', exact: true })).toBeVisible();
            await expect(menu.getByRole('menuitem', { name: 'Next Swipe', exact: true })).toBeVisible();
            await page.evaluate(() => {
                window.__swipeLeft = 0;
                document.querySelector('#chat > .mes[mesid="1"] .swipe_left').addEventListener('click', () => window.__swipeLeft++);
            });
            await menu.getByRole('menuitem', { name: 'Previous Swipe', exact: true }).click();
            await expect.poll(() => page.evaluate(() => window.__swipeLeft)).toBe(1);
        });

        test('a reply that streams into the newest message leaves focus and the Tab stops where they are', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await roleplay.open(page, baseURL);
            await focusTranscriptFromComposer(page, roleplay);
            await page.keyboard.press('ArrowUp');
            await page.keyboard.press('ArrowUp');
            await expect.poll(() => focusedPlace(page)).toBe(LAST - 2);

            const result = await page.evaluate(async () => {
                const text = document.querySelector('#chat > .mes:last-child .mes_text');
                for (let step = 1; step <= 300; step++) {
                    text.innerHTML = `<p>${'streamed words '.repeat(step)}<a href="https://example.com">link ${step}</a></p>`;
                    if (step % 20 === 0) await new Promise(resolve => requestAnimationFrame(resolve));
                }
                return [...text.querySelectorAll('a')].map(link => link.tabIndex);
            });
            expect(result).toEqual([-1]);
            expect(await focusedPlace(page)).toBe(LAST - 2);
        });

        test('a message that arrives while another has focus changes no focus, and the sizes follow', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await roleplay.open(page, baseURL);
            await focusTranscriptFromComposer(page, roleplay);
            await page.keyboard.press('ArrowUp');
            await expect.poll(() => focusedPlace(page)).toBe(LAST - 1);

            await page.evaluate(async () => {
                const context = window.SillyTavern.getContext();
                const message = { name: 'Seraphina', is_user: false, is_system: false, send_date: new Date().toISOString(), mes: 'A message that arrives.', extra: {} };
                context.chat.push(message);
                context.addOneMessage(message);
            });
            await expect(page.locator('#chat > .mes[mesid]')).toHaveCount(LAST + 1);
            await expect(page.locator('#chat > .mes[mesid]').last()).toHaveAttribute('aria-posinset', String(LAST + 1));
            await expect(page.locator('#chat > .mes[mesid]').first()).toHaveAttribute('aria-setsize', String(LAST + 1));
            expect(await focusedPlace(page)).toBe(LAST - 1);
            await expect(page.locator('#chat > .mes[tabindex="0"]')).toHaveAttribute('aria-posinset', String(LAST - 1));
        });

        test('a focused message that is removed hands focus to the message that takes its place', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await roleplay.open(page, baseURL);
            await focusTranscriptFromComposer(page, roleplay);
            await page.keyboard.press('ArrowUp');
            await page.keyboard.press('ArrowUp');
            await expect.poll(() => focusedPlace(page)).toBe(LAST - 2);

            await page.evaluate(() => document.querySelector('#chat > .mes[mesid="9"]').remove());
            await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('mesid'))).toBe('10');
        });

        test('Up from the first message reaches Show More, and the message above the old first one takes focus after the load', async ({ page, baseURL }) => {
            test.setTimeout(180_000);
            await roleplay.open(page, baseURL, { messages: manyMessages(140) });
            await focusTranscriptFromComposer(page, roleplay);
            await page.keyboard.press('Home');
            await expect.poll(() => focusedPlace(page)).toBe(41);
            await page.keyboard.press('ArrowUp');
            await expect(page.locator('#show_more_messages')).toBeFocused();
            // Down goes back to the first message, and Up again to the button.
            await page.keyboard.press('ArrowDown');
            await expect.poll(() => focusedPlace(page)).toBe(41);
            await page.keyboard.press('ArrowUp');
            await page.keyboard.press('Enter');
            await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('mesid'))).toBe('39');
            await expect(page.locator('#chat > .mes[mesid]')).toHaveCount(140);
        });
    });

    test.describe('conversation', () => {
        test('a message that arrives and a render of the timeline leave focus on the message that has it', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await conversation.open(page, baseURL);
            await focusTranscriptFromComposer(page, conversation);
            await page.keyboard.press('ArrowUp');
            await page.keyboard.press('ArrowUp');
            await expect.poll(() => focusedPlace(page)).toBe(LAST - 2);

            await page.evaluate(async () => {
                const { renderConversationTimeline } = await import('/scripts/sillybunny-conversation/timeline-render.js');
                renderConversationTimeline();
            });
            await expect.poll(() => focusedPlace(page)).toBe(LAST - 2);

            await page.evaluate(async () => {
                const { appendConversationChatMessage } = await import('/scripts/sillybunny-conversation/conversation-store.js');
                const { renderConversationTimeline } = await import('/scripts/sillybunny-conversation/timeline-render.js');
                const character = window.SillyTavern.getContext().characters.find(entry => /Seraphina/.test(entry?.name ?? ''));
                appendConversationChatMessage(character.avatar, { role: 'assistant', name: 'Seraphina', mes: 'A message that arrives.', extra: {} });
                renderConversationTimeline();
            });
            await expect(page.locator(conversation.item)).toHaveCount(LAST + 1);
            await expect.poll(() => focusedPlace(page)).toBe(LAST - 2);
            await expect(page.locator(conversation.item).last()).toHaveAttribute('aria-setsize', String(LAST + 1));
        });
    });
});
