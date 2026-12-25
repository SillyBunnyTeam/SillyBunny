import { afterEach, describe, expect, test } from '@jest/globals';
import { openChatFromHome, readOpenedChat } from '../../support/app/chat.js';

/*
 * What a fake page can prove about `openChatFromHome()`: which options it refuses, the order of its steps, and the answer of its
 * predicate for the states that a chat open goes through. That the app reaches those states, and that a message sent after the
 * return goes into the chat that stays, is proved in tests/e2e/ci/support-modules.e2e.js.
 */

/** A page that records the order of calls. `waitForFunction()` runs the predicate against the `window` that the test set. */
function createChatPage({ plan = { avatar: 'a.png', temporary: false, before: [], loadsNeeded: 1 }, waitFails = false } = {}) {
    const calls = [];
    const page = {
        calls,
        url: () => 'http://app.test/',
        evaluate: async (fn, arg) => {
            calls.push(['evaluate', fn.name, arg]);
            return fn.name === 'beginOpen' ? plan : { loads: 0, chatId: 'default' };
        },
        waitForFunction: async (predicate, arg, options) => {
            calls.push(['waitForFunction', predicate.name, arg, options]);
            if (waitFails) throw new Error('Timeout 30000ms exceeded.');
        },
    };
    const control = { click: async () => { calls.push(['click']); } };
    return { page, control, calls };
}

describe('openChatFromHome() arguments', () => {
    test.each([
        ['no avatar', {}, /needs `avatar`/],
        ['an empty avatar', { avatar: '' }, /needs `avatar`/],
        ['an avatar that is not a string', { avatar: 7 }, /needs `avatar`/],
        ['an avatar with a temporary chat', { avatar: 'a.png', temporary: true }, /not both/],
    ])('refuses %s before it touches the page', async (_label, options, message) => {
        const { page, control, calls } = createChatPage();

        await expect(openChatFromHome(page, control, options)).rejects.toThrow(message);
        expect(calls).toEqual([]);
    });

    test('takes a temporary chat with no avatar', async () => {
        const { page, control } = createChatPage();

        await expect(openChatFromHome(page, control, { temporary: true })).resolves.toBeUndefined();
    });
});

describe('openChatFromHome() steps', () => {
    test('reads the plan, then clicks, then waits for the plan with the timeout that it was given', async () => {
        const plan = { avatar: 'a.png', temporary: false, before: ['old'], loadsNeeded: 2 };
        const { page, control, calls } = createChatPage({ plan });

        await openChatFromHome(page, control, { avatar: 'a.png', timeout: 5000 });

        expect(calls.map(([step, name]) => (name ? `${step} ${name}` : step))).toEqual(['evaluate beginOpen', 'click', 'waitForFunction readOpenedChat']);
        expect(calls[0][2]).toEqual({ avatar: 'a.png', temporary: false });
        expect(calls[2].slice(2)).toEqual([plan, { timeout: 5000 }]);
    });

    test('names the loads that were needed and the chat that it found when the wait times out', async () => {
        const plan = { avatar: 'a.png', temporary: false, before: ['old'], loadsNeeded: 2 };
        const { page, control } = createChatPage({ plan, waitFails: true });

        await expect(openChatFromHome(page, control, { avatar: 'a.png' })).rejects.toThrow(/needed 2 load\(s\) and the app had 0; the chat is "default" and the character had the chats \["old"\] before the click/);
    });
});

describe('readOpenedChat() for the states of a chat open', () => {
    afterEach(() => {
        delete global.window;
    });

    /** Sets the page: the count of loads, the open chat and the character. `characterId` undefined means no character. */
    function setPage({ loads, chatId, avatar = 'a.png', characterId = 0, throws = false }) {
        global.window = {
            sbOpenChatFromHome: { loads },
            SillyTavern: {
                getContext() {
                    if (throws) throw new Error('modules are initialising');
                    return { characterId, characters: [{ avatar }], getCurrentChatId: () => chatId };
                },
            },
        };
    }

    const FIRST_CHAT = { avatar: 'a.png', temporary: false, before: [], loadsNeeded: 1 };
    const SECOND_CHAT = { avatar: 'a.png', temporary: false, before: ['old'], loadsNeeded: 2 };

    test.each([
        ['a character with no chat file, before its one load', FIRST_CHAT, { loads: 0, chatId: 'a - first' }, false],
        ['a character with no chat file, after its one load', FIRST_CHAT, { loads: 1, chatId: 'a - first' }, true],
        ['a character with a chat file, after the first load, which shows the old chat', SECOND_CHAT, { loads: 1, chatId: 'old' }, false],
        ['a character with a chat file, when the card names the new chat but the new chat has not loaded', SECOND_CHAT, { loads: 1, chatId: 'a - new' }, false],
        ['a character with a chat file, when the second load has ended with the old chat still named', SECOND_CHAT, { loads: 2, chatId: 'old' }, false],
        ['a character with a chat file, after the second load', SECOND_CHAT, { loads: 2, chatId: 'a - new' }, true],
        ['the character of another card, after the loads', SECOND_CHAT, { loads: 2, chatId: 'a - new', avatar: 'b.png' }, false],
        ['no open chat', FIRST_CHAT, { loads: 1, chatId: undefined }, false],
        ['an app that is still starting', FIRST_CHAT, { loads: 1, chatId: 'a - first', throws: true }, false],
    ])('%s', (_label, plan, page, expected) => {
        setPage(page);

        expect(readOpenedChat(plan)).toBe(expected);
    });

    test('a character that is open already needs one load fewer, and still waits for the new chat', () => {
        const openAlready = { ...SECOND_CHAT, loadsNeeded: 1 };

        setPage({ loads: 0, chatId: 'old' });
        expect(readOpenedChat(openAlready)).toBe(false);
        setPage({ loads: 1, chatId: 'a - new' });
        expect(readOpenedChat(openAlready)).toBe(true);
    });

    test.each([
        ['before the load', { loads: 0, chatId: 'Temporary Chat: 0123456789abcdef' }, false],
        ['after the load', { loads: 1, chatId: 'Temporary Chat: 0123456789abcdef' }, true],
        ['when the chat that loaded is a saved one', { loads: 1, chatId: 'a - first' }, false],
    ])('a temporary chat %s', (_label, page, expected) => {
        setPage(page);

        expect(readOpenedChat({ avatar: null, temporary: true, before: [], loadsNeeded: 1 })).toBe(expected);
    });
});
