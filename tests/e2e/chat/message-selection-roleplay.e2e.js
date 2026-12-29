import { expect, test } from '@playwright/test';
import { expectOpenFocus } from '../../support/helpers/touch-focus.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

/*
 * Roleplay's "Delete messages" is the selection mode of the conversation timeline on the chat's message rows
 * (sillybunny-message-selection.js, sillybunny-editor/message-selection.js). The conversation side is in message-selection.e2e.js.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });

/* ---------- Roleplay: Options > Delete messages ---------- */

const MES = '#chat > .mes[mesid]';
const mes = (page, index) => page.locator(`#chat > .mes[mesid="${index}"]`);
const mesChecked = page => page.locator('#chat > .mes.is-selection-selected');
const mesTitle = page => page.locator('#dialogue_del_mes_count');

/** The chat that each roleplay test starts from: Message 0 to 9, alternating character and user, then the chat the tests add to it. */
const PLAIN_CHAT = Array.from({ length: 10 }, (_, index) => ({ who: index % 2 === 0 ? 'char' : 'user', mes: `Message ${index}` }));

/** Two tool calls belong to the assistant message that follows them (Message 4), a third to Message 9. */
const TOOL_CHAT = [
    { who: 'user', mes: 'U0' },
    { who: 'char', mes: 'C1' },
    { who: 'tool', mes: 'T2a' },
    { who: 'tool', mes: 'T2b' },
    { who: 'char', mes: 'C4' },
    { who: 'user', mes: 'U5' },
    { who: 'char', mes: 'C6' },
    { who: 'user', mes: 'U7' },
    { who: 'tool', mes: 'T8' },
    { who: 'char', mes: 'C9' },
    { who: 'user', mes: 'U10' },
];

async function openRoleplay(page, baseURL, messages = PLAIN_CHAT) {
    const origin = new URL(baseURL).origin;
    const saves = [];
    const settingsSaves = [];
    let settingsVersion = Date.now();
    await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/settings/save') {
            settingsSaves.push(JSON.parse(route.request().postData() ?? '{}'));
            return route.fulfill({ json: { version: ++settingsVersion } });
        }
        if (url.pathname === '/api/chats/save') {
            saves.push(JSON.parse(route.request().postData() ?? '{}'));
            return route.fulfill({ json: {} });
        }
        return route.fallback();
    });
    await bootApp(page, { writes: 'real' });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));
    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();
        if (!context.characters.length) {
            await context.getCharacters();
        }
        const id = context.characters.findIndex(character => /Seraphina/.test(character?.name ?? ''));
        await context.selectCharacterById(id, { switchMenu: false });
    });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));
    await page.evaluate(async (items) => {
        const context = window.SillyTavern.getContext();
        context.chat.length = 0;
        document.querySelector('#chat').replaceChildren();
        for (const [index, item] of items.entries()) {
            const at = new Date(Date.UTC(2026, 8, 30, 12, index)).toISOString();
            if (item.who === 'tool') {
                context.chat.push({ name: 'System', is_user: false, is_system: true, send_date: at, mes: item.mes, extra: { isSmallSys: true, tool_invocations: [{ id: `call-${index}`, name: 'lookup' }] } });
            } else {
                context.chat.push({ name: item.who === 'user' ? 'Tester' : 'Seraphina', is_user: item.who === 'user', is_system: false, send_date: at, mes: item.mes, extra: {} });
            }
        }
        await context.printMessages();
        window.__deleted = [];
        context.eventSource.on(context.eventTypes.MESSAGE_DELETED, id => window.__deleted.push(id));
    }, messages);
    await expect(page.locator(MES)).toHaveCount(messages.length);
    // A chat load focuses the composer after a short wait on a fine pointer; leaving that to the end keeps it from taking focus
    // from a step. A coarse pointer never gets that focus, so no later focus can take one either.
    await expectOpenFocus(page, page.locator('#send_textarea'));
    return { saves, settingsSaves };
}

async function setSelectToEnd(page, enabled) {
    await page.evaluate((value) => {
        window.SillyTavern.getContext().powerUserSettings.delete_messages_select_to_end = value;
    }, enabled);
}

async function openDeleteMessages(page) {
    await page.locator('#options_button').click();
    await page.locator('#option_delete_mes').click();
    await expect(page.locator('#sheld')).toHaveAttribute('data-selection-mode', 'true');
}

async function confirmDelete(page) {
    await page.locator('#dialogue_del_mes_ok').click();
    await page.locator('dialog[open]').getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('#sheld')).toHaveAttribute('data-selection-mode', 'false');
}

const chatTexts = page => page.evaluate(() => window.SillyTavern.getContext().chat.map(message => message.mes));
const mesIds = page => page.locator(MES).evaluateAll(rows => rows.map(node => node.getAttribute('mesid')));
const checkedIds = page => mesChecked(page).evaluateAll(rows => rows.map(node => node.getAttribute('mesid')));

test.describe('roleplay Delete messages', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test('Options > Delete messages starts it with the ids of the delete bar, and /del with no number starts it too', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await openDeleteMessages(page);

        await expect(page.locator('#dialogue_del_mes')).toBeVisible();
        await expect(page.locator('#dialogue_del_mes_cancel')).toBeVisible();
        await expect(mesTitle(page)).toHaveText('0 Selected');
        await expect(page.locator('#dialogue_del_mes_ok')).toBeDisabled();
        await expect(page.locator('#send_form')).toBeHidden();
        await expect(page.locator('#chat > .mes > .sb-selection-check')).toHaveCount(PLAIN_CHAT.length);

        await page.locator('#dialogue_del_mes_cancel').click();
        await expect(page.locator('#sheld')).toHaveAttribute('data-selection-mode', 'false');
        await expect(page.locator('#send_form')).toBeVisible();

        await page.evaluate(() => window.SillyTavern.getContext().SlashCommandParser.commands.del.callback({}, ''));
        await expect(page.locator('#sheld')).toHaveAttribute('data-selection-mode', 'true');
        await expect(mesTitle(page)).toHaveText('0 Selected');
    });

    test('it is refused while a reply is generating', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await page.evaluate(async () => (await import('/script.js')).setSendButtonState(true));
        await page.locator('#options_button').click();
        await page.locator('#option_delete_mes').click();
        await expect(page.locator('#dialogue_del_mes')).toBeHidden();
        await expect(page.locator('#sheld')).not.toHaveAttribute('data-selection-mode', 'true');
        await page.evaluate(async () => (await import('/script.js')).setSendButtonState(false));
    });

    test('by default, clicking a message selects through the end, clicking another moves the start, and clicking the start clears', async ({ page, baseURL }) => {
        const { saves } = await openRoleplay(page, baseURL);
        await openDeleteMessages(page);
        await expect(page.locator('#dialogue_del_mes [data-action-id="select-to-end"]')).toHaveCount(0);

        await mes(page, 5).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['5', '6', '7', '8', '9']);
        await expect(mesTitle(page)).toHaveText('5 Selected');

        await mes(page, 3).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['3', '4', '5', '6', '7', '8', '9']);
        await expect(mesTitle(page)).toHaveText('7 Selected');

        await mes(page, 7).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['7', '8', '9']);
        await expect(mesTitle(page)).toHaveText('3 Selected');

        await mes(page, 7).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual([]);
        await expect(mesTitle(page)).toHaveText('0 Selected');
        await expect(page.locator('#dialogue_del_mes_ok')).toBeDisabled();

        await mes(page, 6).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['6', '7', '8', '9']);
        await confirmDelete(page);
        expect(await chatTexts(page)).toEqual(PLAIN_CHAT.slice(0, 6).map(item => item.mes));
        expect(await mesIds(page)).toEqual(['0', '1', '2', '3', '4', '5']);
        await expect.poll(() => page.evaluate(() => window.__deleted)).toEqual([6]);
        await expect(mes(page, 5)).toHaveClass(/last_mes/);
        await expect.poll(() => saves.at(-1)?.allowShrink).toBe(true);
    });

    test('Customize > Messages > Chat History toggle switches between select-to-end and manual picking', async ({ page, baseURL }) => {
        const { settingsSaves } = await openRoleplay(page, baseURL);
        await openPage(page, 'right:messages');
        const toggle = page.locator('[data-sb-panel="messages"] #delete_messages_select_to_end');
        await expect(toggle).toBeChecked();

        const savesBeforeOff = settingsSaves.length;
        await toggle.click();
        await expect(toggle).not.toBeChecked();
        await expect.poll(() => settingsSaves.slice(savesBeforeOff).at(-1)?.power_user?.delete_messages_select_to_end).toBe(false);
        await page.keyboard.press('Escape');
        await expect(toggle).toBeHidden();

        await openDeleteMessages(page);
        await mes(page, 5).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['5']);
        await page.locator('#dialogue_del_mes_cancel').click();

        await openPage(page, 'right:messages');
        const savesBeforeOn = settingsSaves.length;
        await toggle.click();
        await expect(toggle).toBeChecked();
        await expect.poll(() => settingsSaves.slice(savesBeforeOn).at(-1)?.power_user?.delete_messages_select_to_end).toBe(true);
        await page.keyboard.press('Escape');
        await expect(toggle).toBeHidden();

        await openDeleteMessages(page);
        await mes(page, 5).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['5', '6', '7', '8', '9']);
    });

    test('with Select Following Messages on Delete off, a click toggles a message, Shift-click takes a range, and Select All takes every message', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await setSelectToEnd(page, false);
        await openDeleteMessages(page);

        await mes(page, 3).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['3']);
        await mes(page, 6).locator('.mes_text').click({ modifiers: ['Shift'] });
        expect(await checkedIds(page)).toEqual(['3', '4', '5', '6']);
        await mes(page, 8).locator('.mes_text').click();
        await mes(page, 4).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['3', '5', '6', '8']);
        await expect(mesTitle(page)).toHaveText('4 Selected');

        await page.locator('#sb_message_selection_header .sb-selection-select-all').click();
        await expect(mesTitle(page)).toHaveText(`${PLAIN_CHAT.length} Selected`);
    });

    test('a message and Shift-click on the last message is upstream\'s "this and everything after", and deleting it ends the chat there', async ({ page, baseURL }) => {
        const { saves } = await openRoleplay(page, baseURL);
        await setSelectToEnd(page, false);
        await openDeleteMessages(page);
        await mes(page, 6).locator('.mes_text').click();
        await mes(page, 9).locator('.mes_text').click({ modifiers: ['Shift'] });
        expect(await checkedIds(page)).toEqual(['6', '7', '8', '9']);

        await confirmDelete(page);
        expect(await chatTexts(page)).toEqual(PLAIN_CHAT.slice(0, 6).map(item => item.mes));
        expect(await mesIds(page)).toEqual(['0', '1', '2', '3', '4', '5']);
        await expect(mes(page, 5)).toHaveClass(/last_mes/);
        await expect.poll(() => saves.at(-1)?.allowShrink).toBe(true);
    });

    test('a tail is cut in one step: one MESSAGE_DELETED with the new length, one save, and the itemized prompts of the cut messages go', async ({ page, baseURL }) => {
        const { saves } = await openRoleplay(page, baseURL);
        await page.evaluate(async () => {
            const { itemizedPrompts } = await import('/scripts/itemized-prompts.js');
            itemizedPrompts.push({ mesId: 2 }, { mesId: 5 }, { mesId: 7 });
        });
        await openDeleteMessages(page);
        await mes(page, 5).locator('.mes_text').click();
        const savesBefore = saves.length;

        await confirmDelete(page);
        await expect.poll(() => page.evaluate(() => window.__deleted)).toEqual([5]);
        expect(await page.evaluate(async () => (await import('/scripts/itemized-prompts.js')).itemizedPrompts.map(prompt => prompt.mesId))).toEqual([2]);
        await expect.poll(() => saves.length).toBe(savesBefore + 1);
        expect(saves.at(-1).allowShrink).toBe(true);
        expect(saves.at(-1).chat.slice(1).map(message => message.mes)).toEqual(PLAIN_CHAT.slice(0, 5).map(item => item.mes));
        // The new last message is an assistant message, so it takes the last_mes mark and the swipe controls, as after upstream's handler.
        await expect(mes(page, 4)).toHaveClass(/last_mes/);
        await expect(page.locator('#chat .last_mes .swipe_right')).toBeVisible();
    });

    test('Select All of a chat cuts it to nothing with one MESSAGE_DELETED', async ({ page, baseURL }) => {
        const { saves } = await openRoleplay(page, baseURL);
        await openDeleteMessages(page);
        await page.locator('#sb_message_selection_header .sb-selection-select-all').click();

        await confirmDelete(page);
        await expect.poll(() => page.evaluate(() => window.__deleted)).toEqual([0]);
        expect(await chatTexts(page)).toEqual([]);
        await expect(page.locator(MES)).toHaveCount(0);
        await expect.poll(() => saves.at(-1)?.allowShrink).toBe(true);
    });

    test('in a windowed chat with unrendered older messages, Select All minus one message deletes both unrendered and rendered selections', async ({ page, baseURL }) => {
        const { saves } = await openRoleplay(page, baseURL);
        await setSelectToEnd(page, false);
        await page.evaluate(() => {
            for (let index = 0; index < 4; index++) {
                document.querySelector(`#chat > .mes[mesid="${index}"]`)?.remove();
            }
        });
        await expect(page.locator(MES)).toHaveCount(6);

        await openDeleteMessages(page);
        await page.locator('#sb_message_selection_header .sb-selection-select-all').click();
        await expect(mesTitle(page)).toHaveText('10 Selected');

        await mes(page, 9).locator('.mes_text').click();
        await expect(mesTitle(page)).toHaveText('9 Selected');

        await confirmDelete(page);
        expect(await chatTexts(page)).toEqual(['Message 9']);
        expect(await mesIds(page)).toEqual(['0']);
        expect(await page.locator(MES).first().locator('.mes_text').textContent()).toContain('Message 9');
        await expect.poll(() => saves.at(-1)?.allowShrink).toBe(true);
    });

    test('a tail that holds tool calls is cut in one step, with the tool calls', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL, TOOL_CHAT);
        await openDeleteMessages(page);
        await mes(page, 8).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['8', '9', '10']);

        await confirmDelete(page);
        await expect.poll(() => page.evaluate(() => window.__deleted)).toEqual([8]);
        expect(await chatTexts(page)).toEqual(['U0', 'C1', 'T2a', 'T2b', 'C4', 'U5', 'C6', 'U7']);
    });

    test('Select to End of a message that is not in the middle of anything ends the chat there, in one step', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await setSelectToEnd(page, false);
        await openDeleteMessages(page);
        await mes(page, 3).locator('.mes_text').click();
        await page.locator('#dialogue_del_mes [data-action-id="select-to-end"]').evaluate(button => button.click());
        expect(await checkedIds(page)).toEqual(['3', '4', '5', '6', '7', '8', '9']);

        await confirmDelete(page);
        await expect.poll(() => page.evaluate(() => window.__deleted)).toEqual([3]);
        expect(await mesIds(page)).toEqual(['0', '1', '2']);
    });

    test('a block in the middle is spliced out, the rows renumber, and every message sends MESSAGE_DELETED once', async ({ page, baseURL }) => {
        const { saves } = await openRoleplay(page, baseURL);
        await setSelectToEnd(page, false);
        await page.evaluate(async () => {
            const { itemizedPrompts } = await import('/scripts/itemized-prompts.js');
            itemizedPrompts.push({ mesId: 1 }, { mesId: 4 }, { mesId: 7 });
        });
        await openDeleteMessages(page);
        await mes(page, 2).locator('.mes_text').click();
        await mes(page, 4).locator('.mes_text').click({ modifiers: ['Shift'] });
        await mes(page, 6).locator('.mes_text').click({ modifiers: ['Shift'] });
        expect(await checkedIds(page)).toEqual(['2', '3', '4', '5', '6']);

        await confirmDelete(page);
        expect(await chatTexts(page)).toEqual(['Message 0', 'Message 1', 'Message 7', 'Message 8', 'Message 9']);
        expect(await mesIds(page)).toEqual(['0', '1', '2', '3', '4']);
        expect(await page.locator(MES).evaluateAll(rows => rows.map(node => node.querySelector('.mes_text')?.textContent?.trim()))).toEqual(['Message 0', 'Message 1', 'Message 7', 'Message 8', 'Message 9']);
        // A middle block goes one message at a time, so that the rows renumber; each event carries the length that the chat has after it.
        expect(await page.evaluate(() => window.__deleted)).toEqual([9, 8, 7, 6, 5]);
        // The prompt of a cut message goes, and the one of a message behind the block moves up with its message.
        expect(await page.evaluate(async () => (await import('/scripts/itemized-prompts.js')).itemizedPrompts.map(prompt => prompt.mesId))).toEqual([1, 2]);
        await expect.poll(() => saves.at(-1)?.allowShrink).toBe(true);
        expect(saves.at(-1).chat.slice(1).map(message => message.mes)).toEqual(['Message 0', 'Message 1', 'Message 7', 'Message 8', 'Message 9']);
    });

    test('a tool call is selected and deleted with the assistant message it belongs to, and a block in the middle keeps the rest in order', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL, TOOL_CHAT);
        await setSelectToEnd(page, false);
        await openDeleteMessages(page);

        await mes(page, 2).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['2', '3', '4']);
        await expect(mesTitle(page)).toHaveText('3 Selected');
        await mes(page, 4).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual([]);
        await mes(page, 8).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['8', '9']);
        await mes(page, 9).locator('.mes_text').click();

        await mes(page, 3).locator('.mes_text').click();
        await mes(page, 6).locator('.mes_text').click({ modifiers: ['Shift'] });
        expect(await checkedIds(page)).toEqual(['2', '3', '4', '5', '6']);
        await expect(mesTitle(page)).toHaveText('5 Selected');

        await confirmDelete(page);
        expect(await chatTexts(page)).toEqual(['U0', 'C1', 'U7', 'T8', 'C9', 'U10']);
        expect(await mesIds(page)).toEqual(['0', '1', '2', '3', '4', '5']);
        expect(await page.evaluate(() => window.__deleted)).toHaveLength(5);
    });

    test('/del with toolcalls=false selects a tool call on its own', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL, TOOL_CHAT);
        await setSelectToEnd(page, false);
        await page.evaluate(() => window.SillyTavern.getContext().SlashCommandParser.commands.del.callback({ toolcalls: 'false' }, ''));
        await expect(page.locator('#sheld')).toHaveAttribute('data-selection-mode', 'true');
        await mes(page, 2).locator('.mes_text').click();
        expect(await checkedIds(page)).toEqual(['2']);
    });

    test('Space toggles from the keyboard, Shift+Space takes no range, Shift+ArrowDown extends it, and Escape ends the mode from anywhere', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await setSelectToEnd(page, false);
        await openDeleteMessages(page);

        await mes(page, 2).focus();
        await page.keyboard.press('Space');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Shift+Space');
        expect(await checkedIds(page)).toEqual(['2', '4']);
        await page.keyboard.press('Shift+ArrowDown');
        await expect(mes(page, 5)).toBeFocused();
        expect(await checkedIds(page)).toEqual(['2', '4', '5']);

        await page.evaluate(() => document.activeElement?.blur());
        await page.locator('body').press('Escape');
        await expect(page.locator('#sheld')).toHaveAttribute('data-selection-mode', 'false');
        await expect(page.locator('#dialogue_del_mes')).toBeHidden();
    });

    test('per-message actions are off while it is on, and a Delete that is cancelled in the alert keeps the selection', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await openDeleteMessages(page);
        await mes(page, 4).locator('.mes_text').click();

        await mes(page, 4).hover();
        await expect(mes(page, 4).locator('.mes_buttons')).toBeHidden();
        await mes(page, 4).locator('.ch_name').click({ button: 'right' });
        await expect(page.locator('.sb-action-popover')).toHaveCount(0);
        await mes(page, 4).locator('.mes_text').click({ button: 'right' });
        await expect(page.locator('.sb-action-popover')).toHaveCount(0);
        const style = await mes(page, 4).evaluate(node => ({ standard: getComputedStyle(node).userSelect, webkit: getComputedStyle(node).webkitUserSelect }));
        expect(style).toEqual({ standard: 'none', webkit: 'none' });

        await page.locator('#dialogue_del_mes_ok').click();
        await expect(page.locator('dialog[open]')).toContainText('Delete 6 Messages?');
        await page.locator('dialog[open]').getByRole('button', { name: 'Cancel' }).click();
        expect(await checkedIds(page)).toEqual(['4', '5', '6', '7', '8', '9']);
        expect(await chatTexts(page)).toHaveLength(PLAIN_CHAT.length);
    });

    test('selected messages display a destructive tint, inset ring, and clear 44px gutter across all 8 chat styles, with distinct keyboard focus and forced-colors outlines', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await openDeleteMessages(page);
        await mes(page, 6).locator('.mes_text').click();
        await expect(mesChecked(page)).toHaveCount(4);
        await page.mouse.move(2, 2);

        const styles = [
            { name: 'flat', value: 0 },
            { name: 'bubbles', value: 1 },
            { name: 'document', value: 2 },
            { name: 'echo', value: 3 },
            { name: 'whisper', value: 4 },
            { name: 'hush', value: 5 },
            { name: 'ripple', value: 6 },
            { name: 'tide', value: 7 },
        ];

        for (const style of styles) {
            await page.evaluate(async (chatDisplay) => {
                const powerUser = await import('/scripts/power-user.js');
                powerUser.power_user.chat_display = chatDisplay;
                await powerUser.loadPowerUserSettings({ power_user: powerUser.power_user }, { themes: [], context: [], instruct: [], sysprompt: [], reasoning: [] });
            }, style.value);

            const snapshot = await page.evaluate((styleName) => {
                const surfaceBg = (row) => {
                    if (styleName === 'bubbles') return getComputedStyle(row, '::before').backgroundColor;
                    if (styleName === 'echo') return getComputedStyle(row.querySelector('.mes_text')).backgroundColor;
                    if (styleName === 'tide') return getComputedStyle(row.querySelector('.mes_text p') ?? row.querySelector('.mes_text')).backgroundColor;
                    return getComputedStyle(row).backgroundColor;
                };
                const read = (index) => {
                    const row = document.querySelector(`#chat > .mes[mesid="${index}"]`);
                    const check = row.querySelector(':scope > .sb-selection-check');
                    const avatar = row.querySelector('.mesAvatarWrapper');
                    const after = getComputedStyle(row, '::after');
                    return {
                        surface: surfaceBg(row),
                        documentBlockTransparent: styleName !== 'document' || getComputedStyle(row.querySelector('.mes_block')).backgroundColor === 'rgba(0, 0, 0, 0)',
                        padStart: getComputedStyle(row).paddingInlineStart,
                        afterContent: after.content,
                        afterShadow: after.boxShadow,
                        checkClearsAvatar: avatar && getComputedStyle(avatar).display !== 'none'
                            ? check.getBoundingClientRect().right <= avatar.getBoundingClientRect().left + 1
                            : true,
                    };
                };
                return {
                    unselChar: read(0),
                    unselUser: read(1),
                    selChar: read(6),
                    selUser: read(7),
                };
            }, style.name);

            expect(snapshot.selChar.afterContent, `${style.name} char ::after content`).not.toBe('none');
            expect(snapshot.selChar.afterShadow, `${style.name} char ::after ring`).toContain('inset');
            expect(snapshot.selUser.afterShadow, `${style.name} user ::after ring`).toContain('inset');
            expect(snapshot.unselChar.afterContent, `${style.name} unselected ::after`).toBe('none');
            expect(snapshot.selChar.surface, `${style.name} char tint differs`).not.toBe(snapshot.unselChar.surface);
            expect(snapshot.selUser.surface, `${style.name} user tint differs`).not.toBe(snapshot.unselUser.surface);
            expect(snapshot.selChar.documentBlockTransparent, `${style.name} mes_block reveals tint`).toBe(true);
            expect(snapshot.selChar.padStart, `${style.name} 44px start gutter`).toBe('44px');
            expect(snapshot.selChar.checkClearsAvatar, `${style.name} check clears avatar`).toBe(true);
        }

        await mes(page, 6).focus();
        await page.keyboard.press('ArrowDown');
        await expect(mes(page, 7)).toBeFocused();
        const focusComparison = await page.evaluate(() => {
            const unfocused = document.querySelector('#chat > .mes[mesid="6"]');
            const focused = document.querySelector('#chat > .mes[mesid="7"]');
            return {
                unfocusedAfterShadow: getComputedStyle(unfocused, '::after').boxShadow,
                focusedAfterShadow: getComputedStyle(focused, '::after').boxShadow,
                focusedOutlineColor: getComputedStyle(focused).outlineColor,
            };
        });
        expect((focusComparison.focusedAfterShadow.match(/inset/g) ?? []).length).toBeGreaterThanOrEqual(3);
        expect(focusComparison.focusedAfterShadow).not.toBe(focusComparison.unfocusedAfterShadow);
        expect(focusComparison.focusedOutlineColor).toBe('rgba(0, 0, 0, 0)');

        await page.emulateMedia({ forcedColors: 'active' });
        const forced = await page.evaluate(() => {
            const readOutline = (selector) => {
                const cs = getComputedStyle(document.querySelector(selector));
                return { width: cs.outlineWidth, style: cs.outlineStyle, offset: cs.outlineOffset, color: cs.outlineColor };
            };
            return {
                unfocusedSelected: readOutline('#chat > .mes[mesid="6"]'),
                focusedSelected: readOutline('#chat > .mes[mesid="7"]'),
            };
        });
        expect(forced.unfocusedSelected).toMatchObject({ width: '2px', style: 'solid', offset: '-2px' });
        expect(forced.focusedSelected).toMatchObject({ width: '2px', style: 'solid', offset: '-2px' });
        expect(forced.focusedSelected.color).not.toBe(forced.unfocusedSelected.color);
        await page.emulateMedia({ forcedColors: 'none' });

        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const motionDurations = await page.evaluate(() => {
            const target = document.querySelector('#chat > .mes[mesid="6"]');
            const hadReducedMotion = document.body.classList.contains('reduced-motion');
            document.body.classList.remove('reduced-motion');
            const normal = getComputedStyle(target).transitionDuration;
            document.body.classList.add('reduced-motion');
            const bodyReduced = getComputedStyle(target).transitionDuration;
            document.body.classList.toggle('reduced-motion', hadReducedMotion);
            return { normal, bodyReduced };
        });
        expect(motionDurations.normal).not.toBe('0s');
        expect(motionDurations.bodyReduced).toBe('0s');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const mediaReduced = await page.evaluate(() => {
            const hadReducedMotion = document.body.classList.contains('reduced-motion');
            document.body.classList.remove('reduced-motion');
            const duration = getComputedStyle(document.querySelector('#chat > .mes[mesid="6"]')).transitionDuration;
            document.body.classList.toggle('reduced-motion', hadReducedMotion);
            return duration;
        });
        expect(mediaReduced).toBe('0s');
    });
});

test.describe('roleplay Delete messages on a touch screen', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('on mobile Bubbles and Ripple, selected messages keep a clear 44px gutter beside avatars and paint the delete highlight', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await openDeleteMessages(page);
        await mes(page, 6).locator('.mes_text').tap();
        await expect(mesChecked(page)).toHaveCount(4);

        for (const style of [{ name: 'bubbles', value: 1 }, { name: 'ripple', value: 6 }]) {
            await page.evaluate(async (chatDisplay) => {
                const powerUser = await import('/scripts/power-user.js');
                powerUser.power_user.chat_display = chatDisplay;
                await powerUser.loadPowerUserSettings({ power_user: powerUser.power_user }, { themes: [], context: [], instruct: [], sysprompt: [], reasoning: [] });
            }, style.value);

            const metrics = await page.evaluate((styleName) => {
                const unsel = document.querySelector('#chat > .mes[mesid="0"]');
                const sel = document.querySelector('#chat > .mes[mesid="6"]');
                const check = sel.querySelector(':scope > .sb-selection-check');
                const avatar = sel.querySelector('.mesAvatarWrapper');
                const surface = row => (styleName === 'bubbles' ? getComputedStyle(row, '::before').backgroundColor : getComputedStyle(row).backgroundColor);
                return {
                    padStart: getComputedStyle(sel).paddingInlineStart,
                    checkRight: check.getBoundingClientRect().right,
                    avatarLeft: avatar.getBoundingClientRect().left,
                    afterShadow: getComputedStyle(sel, '::after').boxShadow,
                    unselSurface: surface(unsel),
                    selSurface: surface(sel),
                };
            }, style.name);

            expect(metrics.padStart, `mobile ${style.name} gutter`).toBe('44px');
            expect(metrics.checkRight, `mobile ${style.name} check does not overlap avatar`).toBeLessThanOrEqual(metrics.avatarLeft + 1);
            expect(metrics.afterShadow, `mobile ${style.name} inset ring`).toContain('inset');
            expect(metrics.selSurface, `mobile ${style.name} tint differs`).not.toBe(metrics.unselSurface);
        }
    });

    test('on mobile Bubbles without avatars, the last message keeps its room for the swipe controls outside selection mode', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await page.evaluate(async () => {
            const powerUser = await import('/scripts/power-user.js');
            powerUser.power_user.chat_display = 1;
            await powerUser.loadPowerUserSettings({ power_user: powerUser.power_user }, { themes: [], context: [], instruct: [], sysprompt: [], reasoning: [] });
            document.body.classList.add('hideChatAvatars');
        });
        await expect(page.locator('#chat > .last_mes')).toHaveCSS('padding-bottom', '20px');
    });

    test('by default, tapping a message selects through the end and hides Select to End', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await mes(page, 2).locator('.mes_text').dispatchEvent('contextmenu');
        await expect(page.locator('#sheld')).not.toHaveAttribute('data-selection-mode', 'true');

        await openDeleteMessages(page);
        await expect(page.locator('#dialogue_del_mes [data-action-id="select-to-end"]')).toHaveCount(0);
        await mes(page, 4).locator('.mes_text').tap();
        expect(await checkedIds(page)).toEqual(['4', '5', '6', '7', '8', '9']);
        await expect(mesTitle(page)).toHaveText('6 Selected');

        await mes(page, 6).locator('.mes_text').tap();
        expect(await checkedIds(page)).toEqual(['6', '7', '8', '9']);
        await mes(page, 6).locator('.mes_text').tap();
        expect(await checkedIds(page)).toEqual([]);
    });

    test('with Select Following Messages on Delete off, taps toggle and Select to End takes the rest of the chat', async ({ page, baseURL }) => {
        await openRoleplay(page, baseURL);
        await setSelectToEnd(page, false);
        await openDeleteMessages(page);
        await mes(page, 4).locator('.mes_text').tap();
        await mes(page, 6).locator('.mes_text').tap();
        expect(await checkedIds(page)).toEqual(['4', '6']);
        const toEnd = page.locator('#dialogue_del_mes [data-action-id="select-to-end"]');
        await expect(toEnd).toBeVisible();
        await toEnd.tap();
        expect(await checkedIds(page)).toEqual(['4', '5', '6', '7', '8', '9']);
        await expect(mesTitle(page)).toHaveText('6 Selected');
    });
});
