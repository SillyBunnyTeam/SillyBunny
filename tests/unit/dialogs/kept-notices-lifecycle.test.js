/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

const { followNotificationStore, hasNotice, isWorkHeld, raiseNotice, withdrawNotice } = await import('../../../public/scripts/sillybunny-request-errors.js');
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
        store.open({ arrive() {}, start() {}, leave: (_card, remove) => remove(), close() {} });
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
