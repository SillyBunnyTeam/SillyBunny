/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

const loadAction = jest.fn();
jest.unstable_mockModule('../../../public/scripts/sillybunny-notification-kept.js', () => ({ loadAction }));
const { followNotificationStore, hasNotice, isWorkHeld, raiseNotice, settleNotices, withdrawNotice, withdrawNotices } = await import('../../../public/scripts/sillybunny-request-errors.js');
const harness = useToastrHarness();
const { advance, finishAnimations } = harness;
let store;

beforeEach(() => {
    globalThis.toastr = harness.toastr;
    store = harness.toastQueue.notificationStore;
    followNotificationStore(store);
});

const UNSAVED = { type: 'error', title: 'Your chat “Main” is not saved', text: 'Keep this page open' };
const cards = () => [...document.querySelectorAll('.toast')].filter(toast => !toast.classList.contains('sb-toast-leaving'));

// The recorder of the other tests knows nothing of a banner that times out, a button that closes its card or a list that is cleared.
describe('a notice on the real notification store', () => {
    test('is still known after its banner has timed out, and the state behind it ends it in the list', async () => {
        raiseNotice('chat:nova', { ...UNSAVED, timeOut: 1000 });
        await advance(5000);
        await finishAnimations();
        expect(hasNotice('chat:nova')).toBe(true);

        withdrawNotice('chat:nova');
        await finishAnimations();
        expect(hasNotice('chat:nova')).toBe(false);
        expect(store.entries).toEqual([]);
    });

    test('is forgotten when the user closes it, so that a closed message holds back no reload', async () => {
        raiseNotice('chat:nova', { ...UNSAVED, critical: true });
        expect(isWorkHeld()).toBe(true);

        cards()[0].click();
        await advance(1000);
        await finishAnimations();
        expect(hasNotice('chat:nova')).toBe(false);
        expect(isWorkHeld()).toBe(false);
    });

    test('is about the owner of its chat, unless it names something else', () => {
        const chat = { chat: { avatar: 'nova.png' }, file: 'Main' };
        raiseNotice('one', { ...UNSAVED, chat });
        raiseNotice('two', { ...UNSAVED, chat, from: { extension: 'in-chat-agents' } });
        raiseNotice('three', UNSAVED);
        store.open({ arrive() {}, leave: (_card, remove) => remove(), close() {} });
        expect(store.entries.map(({ entry }) => entry.from)).toEqual([null, { extension: 'in-chat-agents' }, { avatar: 'nova.png' }]);
        store.close();
    });

    test('is forgotten when the whole list is cleared', async () => {
        raiseNotice('preset:story', { type: 'error', title: 'Your preset could not be saved', text: 'Check the server connection' });
        await advance(10000);
        await finishAnimations();
        store.clear();
        expect(hasNotice('preset:story')).toBe(false);
    });

    test('with a button runs its action once, and closes', async () => {
        const run = jest.fn();
        raiseNotice('reply:nova', { type: 'warning', title: 'Reply in “Main” was lost', text: 'The server stopped', button: { label: 'Regenerate', run } });
        cards()[0].querySelector('button.menu_button').click();
        await advance(1000);
        await finishAnimations();
        expect(run).toHaveBeenCalledTimes(1);
        expect(hasNotice('reply:nova')).toBe(false);
    });

    test('takes the place of the earlier one about the same thing, also with other words', async () => {
        raiseNotice('chat:nova', { ...UNSAVED, critical: true });
        raiseNotice('chat:nova', { type: 'warning', title: 'Your chat “Main” was not changed', text: 'Its messages are gone' });
        await advance(20000);
        await finishAnimations();
        expect(cards().map(card => card.querySelector('.toast-title').textContent)).toEqual(['Your chat “Main” was not changed']);
        expect(hasNotice('chat:nova')).toBe(true);
        expect(isWorkHeld()).toBe(false);
    });

    test.each([['chat:nova', 'chat:orion'], ['chat:orion', 'chat:nova']])('about one of two chats with the same name ends alone (%s)', async (over, stays) => {
        raiseNotice('chat:nova', UNSAVED);
        raiseNotice('chat:orion', UNSAVED);
        await advance(20000);
        await finishAnimations();

        withdrawNotice(over);
        await finishAnimations();
        expect(hasNotice(stays)).toBe(true);
        expect(cards()).toHaveLength(1);
    });
});

describe('a notice from before the last load of the page', () => {
    const PAGE = { handle: 'robin', run: 'run-1' };
    const LOST = { type: 'warning', title: 'Reply in “Main” was lost', text: 'The server stopped' };
    const load = async (...notices) => {
        store.follow(PAGE);
        notices.forEach(([key, notice]) => raiseNotice(key, notice));
        await advance(20000);
        await finishAnimations();
        harness.load(PAGE);
    };
    const titles = () => store.entries.map(({ entry }) => entry.texts().title);

    test('is known, holds no work of this page, and ends with its state', async () => {
        await load(['reply:nova', { ...LOST, critical: true }], ['reply:orion', LOST]);
        expect([hasNotice('reply:nova'), isWorkHeld()]).toEqual([true, false]);
        withdrawNotice('reply:nova');
        expect(hasNotice('reply:nova')).toBe(false);
        expect(titles()).toEqual([LOST.title]);
        harness.load(PAGE);
        expect(titles()).toEqual([LOST.title]);
    });

    test('is known also when the page found it before it followed the list', async () => {
        await load(['reply:nova', LOST]);
        followNotificationStore(store);
        expect(hasNotice('reply:nova')).toBe(true);
    });

    test('is forgotten when the user dismisses it', async () => {
        await load(['reply:nova', LOST]);
        store.entries[0].entry.dismiss();
        expect(hasNotice('reply:nova')).toBe(false);
    });

    test('ends when its chat is gone', async () => {
        const chat = { chat: { avatar: 'nova.png' }, file: 'Main' };
        await load(['reply:nova', { ...LOST, chat }], ['reply:orion', LOST]);
        withdrawNotices(({ chat: owner }) => owner?.chat.avatar === 'nova.png');
        expect([hasNotice('reply:nova'), hasNotice('reply:orion')]).toEqual([false, true]);
    });

    test('ends when its action says that its state is over, and loads that action only for this', async () => {
        const action = { name: 'open-conversation', values: { conversation: 'a', chat: 'b' } };
        let holds = true;
        loadAction.mockImplementation(async () => ({ holds: () => holds }));
        await load(['message', { ...LOST, action, onclick: () => {}, holds: () => true }], ['other', { ...LOST, action, onclick: () => {} }]);
        expect(loadAction).not.toHaveBeenCalled();
        settleNotices();
        await new Promise(resolve => process.nextTick(resolve));
        await harness.flush();
        expect(loadAction.mock.calls).toEqual([[{ ...action, ends: true }, 'message']]);
        expect(hasNotice('message')).toBe(true);
        holds = false;
        settleNotices();
        expect([hasNotice('message'), hasNotice('other')]).toEqual([false, true]);
    });

    test('stays as it is when the state that it is about says the same again, and has no banner', async () => {
        await load(['extensions', { type: 'warning', title: '2 extensions could not be loaded', text: 'Dice, Timelines' }]);
        raiseNotice('extensions', { type: 'warning', title: '2 extensions could not be loaded', text: 'Dice, Timelines', isNews: false });
        expect(harness.toastQueue.getNotificationQueue().shown).toEqual([]);
        expect(titles()).toEqual(['2 extensions could not be loaded']);
        raiseNotice('extensions', { type: 'warning', title: '1 extension could not be loaded', text: 'Dice', isNews: false });
        expect(harness.toastQueue.getNotificationQueue().shown).toHaveLength(1);
        expect(titles()).toEqual([]);
    });
});
