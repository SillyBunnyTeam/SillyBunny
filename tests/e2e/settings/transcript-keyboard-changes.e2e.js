import { expect, test } from '@playwright/test';
import { FIXTURE_CHAT, FORMS, focusTranscriptFromComposer, focusedPlace, manyMessages, walkTabStops } from '../../support/helpers/transcript.js';
import { inEngines } from '../../support/engines.js';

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

        test('a message that arrives while no message has focus takes the Tab stop, also when the chat does not scroll', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await roleplay.open(page, baseURL, { messages: [{ who: 'user', mes: 'Hello.' }] });
            await expect(page.locator('#chat > .mes[mesid="0"]')).toHaveAttribute('tabindex', '0');
            await page.evaluate(() => {
                const context = window.SillyTavern.getContext();
                const message = { name: 'Seraphina', is_user: false, is_system: false, send_date: new Date(Date.UTC(2026, 8, 30, 12, 1)).toISOString(), mes: 'Hello again.', extra: {} };
                context.chat.push(message);
                context.addOneMessage(message, { forceId: context.chat.length - 1, scroll: false, showSwipes: false });
            });
            await expect(page.locator('#chat > .mes[mesid]')).toHaveCount(2);
            await expect(page.locator('#chat > .mes[mesid="1"]')).toHaveAttribute('tabindex', '0');
            await expect(page.locator('#chat > .mes[mesid="0"]')).toHaveAttribute('tabindex', '-1');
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

        test('a message that is moved in the list keeps the focus it had', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await roleplay.open(page, baseURL);
            await focusTranscriptFromComposer(page, roleplay);
            await page.keyboard.press('ArrowUp');
            const place = await focusedPlace(page);

            await page.evaluate(() => {
                const message = document.activeElement;
                message.parentElement.insertBefore(message, message.previousElementSibling);
            });
            await expect.poll(() => focusedPlace(page)).toBe(place);
        });

        test('a message that is deleted, one that is added and a copy of one leave every id unique, and each message named by its own name', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await roleplay.open(page, baseURL);
            await page.evaluate(() => {
                document.querySelector('#chat > .mes[mesid="3"]').remove();
                const copy = document.querySelector('#chat > .mes[mesid="8"]').cloneNode(true);
                copy.setAttribute('mesid', '12');
                copy.querySelector('.name_text').textContent = 'Copy';
                document.querySelector('#chat').append(copy);
            });
            // The copy starts with the names of the message it was copied from; the transcript renames it in its next frame.
            const sourceName = await page.locator('#chat > .mes[mesid="8"]').getAttribute('aria-labelledby');
            await expect(page.locator('#chat > .mes[mesid="12"]')).not.toHaveAttribute('aria-labelledby', sourceName);
            const result = await page.evaluate(() => {
                const ids = [...document.querySelectorAll('#chat [id]')].map(element => element.id);
                const unnamed = [...document.querySelectorAll('#chat > .mes[mesid]')].filter(message => !message.contains(document.getElementById(message.getAttribute('aria-labelledby'))) || !message.contains(document.getElementById(message.getAttribute('aria-describedby')))).length;
                return { duplicates: ids.length - new Set(ids).size, unnamed, copy: document.getElementById(document.querySelector('#chat > .mes[mesid="12"]').getAttribute('aria-labelledby')).textContent };
            });
            expect(result).toEqual({ duplicates: 0, unnamed: 0, copy: 'Copy' });
        });

        test('focus that left the transcript is not pulled back when the chat is replaced', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await roleplay.open(page, baseURL);
            await page.locator('#chat > .mes[mesid="8"] .mes_text').click();
            await expect(page.locator('#chat > .mes[mesid="8"]')).toBeFocused();
            // The transcript notes in a timer task of its own that the focus left, so that a message which goes away is told from a blur.
            // A chat that is replaced before that task runs still counts as holding the focus, and the timer set here runs after it.
            await page.evaluate(() => {
                document.activeElement.blur();
                return new Promise(resolve => setTimeout(resolve));
            });
            await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);

            await page.evaluate(async () => {
                // What a switch to another chat does to the list: the nodes go and a new set is drawn.
                document.querySelector('#chat').replaceChildren();
                await window.SillyTavern.getContext().printMessages();
            });
            await expect(page.locator('#chat > .mes[mesid]')).toHaveCount(FIXTURE_CHAT.length);
            const stayed = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(document.activeElement === document.body))))));
            expect(stayed, 'the page keeps its focus on the body').toBe(true);
        });

        test('Up from the first message reaches Show More, and the message above the old first one takes focus after the load', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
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

    for (const form of Object.values(FORMS)) {
        test(`${form.name}: every message takes its Tab stops again when selection mode ends`, async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await form.open(page, baseURL);
            await page.evaluate(async () => {
                const { openMessageSelection } = await import('/scripts/sillybunny-message-selection.js');
                await openMessageSelection();
            });
            await expect(page.locator('#sheld')).toHaveAttribute('data-selection-mode', 'true');
            // The mode gives the rows an arrow-key stop of its own, which moves with the keys and stays where it was left.
            await page.locator(form.item).nth(2).focus();
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('ArrowDown');
            await page.evaluate(async () => {
                const { cancelMessageSelection } = await import('/scripts/sillybunny-message-selection.js');
                cancelMessageSelection();
            });
            await expect(page.locator('#sheld')).toHaveAttribute('data-selection-mode', 'false');

            await expect(page.locator(`${form.container} > [tabindex="0"]`)).toHaveCount(1);
            await expect(page.locator(`${form.item}[tabindex="0"]`)).toHaveCount(1);
            const { inTranscript } = await walkTabStops(page, form);
            const places = new Set(inTranscript.map(stop => stop.split('|')[0]));
            expect([...places], 'Tab visits one message').toHaveLength(1);
        });
    }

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

        test('a line for a pinned message is a group without a place, and the messages count only themselves', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await conversation.open(page, baseURL, { pins: [3] });
            const line = page.locator('#sb_conversation_timeline > .sb-conversation-event');
            await expect(line).toHaveAttribute('role', 'group');
            await expect(line).not.toHaveAttribute('aria-posinset', /.*/);
            const places = await page.locator(conversation.item).evaluateAll(items => items.map(item => [item.getAttribute('aria-posinset'), item.getAttribute('aria-setsize')]));
            expect(places).toEqual(Array.from({ length: LAST }, (_, index) => [String(index + 1), String(LAST)]));
        });
    });
});
