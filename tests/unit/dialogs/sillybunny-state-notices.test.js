/**
 * @jest-environment jsdom
 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { useToastrHarness } from '../../support/util/toastr-harness.js';
import { raiseNotice, withdrawNotice } from '../../../public/scripts/sillybunny-request-errors.js';

const harness = useToastrHarness();
const { advance, finishAnimations, flush } = harness;

let store;

beforeEach(() => {
    store = harness.toastQueue.notificationStore;
    withdrawNotice('chat');
    withdrawNotice('other');
});

const banners = () => harness.toastQueue.getNotificationQueue().shown;
const listed = () => store.entries.map(({ entry }) => entry.element.querySelector('.toast-message').textContent);

/** Lets the banner on screen go into the list. */
async function letGo() {
    await advance(4000);
    await finishAnimations();
}

describe('a notice of a state', () => {
    test('a notice with the same key takes the place of the earlier one, with other words too', async () => {
        raiseNotice('chat', { type: 'warning', title: 'Two failed', text: 'The last 2 failed' });
        await letGo();
        raiseNotice('chat', { type: 'warning', title: 'Two failed', text: 'The last 3 failed' });
        raiseNotice('other', { type: 'warning', title: 'Two failed', text: 'Another chat' });
        await letGo();
        await letGo();

        expect(listed()).toEqual(['Another chat', 'The last 3 failed']);
    });

    test('withdrawing it takes it from the screen and from the list', async () => {
        raiseNotice('chat', { type: 'error', title: 'Not saved', text: 'Keep this page open', critical: true });
        await advance(60_000);
        expect(banners()).toHaveLength(1);
        withdrawNotice('chat');
        await finishAnimations();
        expect(banners()).toHaveLength(0);
        expect(listed()).toEqual([]);

        raiseNotice('chat', { type: 'error', title: 'Not saved', text: 'Once more' });
        await letGo();
        expect(listed()).toEqual(['Once more']);
        withdrawNotice('chat');
        await flush();
        expect(listed()).toEqual([]);
    });

    test('withdrawing one that the user dismissed does nothing', async () => {
        raiseNotice('chat', { type: 'error', title: 'Not saved', text: 'Once' });
        await letGo();
        store.clear();
        await flush();
        const clear = jest.spyOn(harness.toastr, 'clear');
        withdrawNotice('chat');
        expect(clear).not.toHaveBeenCalled();
        clear.mockRestore();
    });

    test('a press on its button runs the action once and ends it', async () => {
        const run = jest.fn();
        raiseNotice('chat', { type: 'error', title: 'Not saved', text: 'Once', button: { label: 'Show Text', run }, critical: true });
        banners()[0].querySelector('.toast-message button').click();
        await advance(0);
        await finishAnimations();

        expect(run).toHaveBeenCalledTimes(1);
        expect(banners()).toHaveLength(0);
        expect(listed()).toEqual([]);
    });

    test.each([['without a button', {}], ['with a button', { button: { label: '<b>Go</b>', run: () => {} } }]])('shows names as text, %s', (name, extra) => {
        raiseNotice('chat', { type: 'error', title: 'Chat <img src=x>', text: 'By <i>Ann</i>', ...extra });
        const [banner] = banners();
        expect(banner.querySelector('.toast-title').textContent).toBe('Chat <img src=x>');
        expect(banner.querySelector('.toast-message').textContent).toContain('By <i>Ann</i>');
        expect(banner.querySelector('img, .toast-message i, b')).toBeNull();
    });
});
