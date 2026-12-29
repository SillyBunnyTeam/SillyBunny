/**
 * @jest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { NOTIFICATION_LIMIT, createNotificationStore } from '../../../public/scripts/sillybunny-toast-notification.js';

const DO_NOT_DISTURB_KEY = 'sb-do-not-disturb';

let store;

/** A message as the queue raises it: a card that toastr built, and what the store needs to know of it. */
function message(name, { type = 'error', text = `${name} text`, button = '', ...rest } = {}) {
    const element = document.createElement('div');
    element.className = `toast toast-${type}`;
    element.innerHTML = `<div class="toast-title">${name}</div><div class="toast-message">${text}${button}</div>`;
    const entry = { element, type, options: {}, critical: false, routine: false, ...rest };
    entry.dismiss = jest.fn(() => {
        store.forget(element);
        element.remove();
    });
    return entry;
}

/** Raises a message that gets no banner, or whose banner is over. */
function listed(name, options) {
    const entry = message(name, options);
    store.raise(entry);
    store.enter(entry.element);
    return entry;
}

const names = () => store.entries.map(({ entry }) => entry.element.querySelector('.toast-title').textContent);
const cards = () => [...store.list.children].map(card => card.querySelector('.toast-title').textContent);
const view = () => ({ arrive: jest.fn(record => store.placeInOrder(record)), leave: jest.fn((element, remove) => remove()), close: jest.fn() });

beforeEach(() => {
    jest.useFakeTimers();
    store = createNotificationStore();
});

afterEach(() => {
    jest.useRealTimers();
    localStorage.clear();
    document.body.innerHTML = '';
});

describe('the entries', () => {
    test('are the messages whose banner is over, newest first, in the order in which they were raised', () => {
        const slow = message('Slow');
        store.raise(slow);
        listed('Second');
        listed('Third');
        expect(names()).toEqual(['Third', 'Second']);

        store.enter(slow.element);
        expect(names()).toEqual(['Third', 'Second', 'Slow']);
        expect(cards()).toEqual(['Third', 'Second', 'Slow']);
    });

    test('are live cards in a hidden element of the page', () => {
        const entry = listed('Failed');
        expect(entry.element.isConnected).toBe(true);
        expect(entry.element.closest('[hidden]')).toBe(store.panel);
    });

    test('carry the time at which the message was raised, and a renewed banner carries the newer time and comes first', () => {
        jest.setSystemTime(1000);
        const older = message('Older');
        store.raise(older);
        jest.setSystemTime(2000);
        listed('Newer');
        jest.setSystemTime(3000);
        store.renew(older.element);
        store.enter(older.element);
        expect(store.entries.map(({ time }) => time)).toEqual([3000, 2000]);
        expect(cards()).toEqual(['Older', 'Newer']);
    });

    test(`are at most ${NOTIFICATION_LIMIT}, and the oldest goes first`, () => {
        const first = listed('0');
        for (let index = 1; index < NOTIFICATION_LIMIT; index += 1) {
            listed(String(index));
        }
        expect(first.dismiss).not.toHaveBeenCalled();
        listed('one more');
        expect(first.dismiss).toHaveBeenCalledTimes(1);
        expect(names()).toHaveLength(50);
        expect(names().at(0)).toBe('one more');
        expect(names().at(-1)).toBe('1');
    });

    test('a banner that shows or waits does not count against the limit and is not dropped for it', () => {
        store = createNotificationStore({ limit: 2 });
        const banner = message('Banner');
        store.raise(banner);
        listed('A');
        listed('B');
        expect(names()).toEqual(['B', 'A']);
        expect(banner.dismiss).not.toHaveBeenCalled();
    });

    test('go when their caller removes the card itself', async () => {
        const entry = listed('Failed');
        const listener = jest.fn();
        store.subscribe(listener);
        entry.element.remove();
        await Promise.resolve();
        expect(names()).toEqual([]);
        expect(store.has(entry.element)).toBe(false);
        expect(listener).toHaveBeenCalled();
    });

    test('all go with clear(), and a banner stays', () => {
        const banner = message('Banner');
        store.raise(banner);
        const entries = ['A', 'B'].map(name => listed(name));
        store.clear();
        expect(names()).toEqual([]);
        expect(entries.every(({ dismiss }) => dismiss.mock.calls.length === 1)).toBe(true);
        expect(store.has(banner.element)).toBe(true);
    });
});

describe('a repeated message', () => {
    const button = '<button type="button">Retry</button>';

    test.each([
        ['an error with the same words', {}, true],
        ['a critical error with a button', { critical: true, button }, true],
        ['a warning with a button', { type: 'warning', button }, true],
        ['an info message without an action', { type: 'info' }, true],
        ['an info message with a button, which can be about another thing', { type: 'info', button }, false],
        ['a success message with a click action', { type: 'success', options: { onclick: () => {} } }, false],
    ])('%s', (name, options, repeats) => {
        const older = listed('Chat not saved', options);
        const newer = message('Chat not saved', options);
        store.raise(newer);
        expect(store.repeatOf(newer)).toBe(repeats ? older : null);
    });

    test('has the same kind, title and text', () => {
        listed('Chat not saved');
        for (const other of [
            message('Chat not saved', { type: 'warning' }),
            message('Settings not saved', { text: 'Chat not saved text' }),
            message('Chat not saved', { text: 'Another reason' }),
        ]) {
            store.raise(other);
            expect(store.repeatOf(other)).toBeNull();
        }
    });
});

describe('the indicator', () => {
    test('shows an entry that the list has not shown, and not a banner that is still to come', () => {
        const entry = message('Failed');
        expect(store.indicator).toBe('none');
        store.raise(entry);
        expect(store.indicator).toBe('none');
        store.enter(entry.element);
        expect(store.indicator).toBe('unseen');
    });

    test('goes when the list opens, and comes back for the next entry', () => {
        listed('A');
        store.open(view());
        expect(store.indicator).toBe('none');
        listed('While it is open');
        store.close();
        expect(store.indicator).toBe('none');
        listed('B');
        expect(store.indicator).toBe('unseen');
    });

    test('goes when the entry goes', () => {
        const entry = listed('A');
        entry.dismiss();
        expect(store.indicator).toBe('none');
    });

    test('gives way to Do Not Disturb', () => {
        listed('A');
        store.setDoNotDisturb(true);
        expect(store.indicator).toBe('dnd');
        store.setDoNotDisturb(false);
        expect(store.indicator).toBe('unseen');
    });
});

describe('the open list', () => {
    test('takes every banner in the order of time, and lets none show', () => {
        const taken = [];
        store = createNotificationStore({
            takeBanner(entry) {
                taken.push(entry);
                store.enter(entry.element);
            },
        });
        const banners = ['A', 'B'].map(name => message(name));
        banners.forEach(entry => store.raise(entry));
        listed('C');
        store.open(view());
        expect(taken).toEqual(banners);
        expect(cards()).toEqual(['C', 'B', 'A']);
        expect(store.allowsBanner(message('Critical', { critical: true }))).toBe(false);
        store.close();
        expect(store.allowsBanner(message('D'))).toBe(true);
    });

    test('hears of a card that arrives, and takes a card that goes out of the page itself', () => {
        const open = view();
        store.open(open);
        const entry = listed('Failed');
        expect(open.arrive).toHaveBeenCalledWith(store.entries[0]);

        const remove = jest.fn();
        store.remove(entry.element, remove);
        expect(open.leave).toHaveBeenCalledWith(entry.element, remove, { animate: true });
        store.close();
        store.remove(entry.element, remove);
        expect(open.leave).toHaveBeenCalledTimes(1);
        expect(remove).toHaveBeenCalledTimes(2);
    });

    test('lets the oldest entry of a full list go without motion', () => {
        store = createNotificationStore({ limit: 1 });
        const open = view();
        store.open(open);
        const oldest = listed('Oldest');
        oldest.dismiss = () => {
            store.forget(oldest.element);
            store.remove(oldest.element, () => oldest.element.remove());
        };
        listed('Newest');
        expect(open.leave).toHaveBeenCalledWith(oldest.element, expect.any(Function), { animate: false });
        expect(names()).toEqual(['Newest']);
    });

    test('drops a routine message whose banner had shown as it closes, and keeps one that never had a banner', () => {
        const shown = message('Shown', { type: 'info', routine: true });
        store.raise(shown);
        store.bannerShown(shown.element);
        store.enter(shown.element);
        listed('Never shown', { type: 'info', routine: true });
        store.open(view());
        expect(names()).toEqual(['Never shown', 'Shown']);
        store.close();
        expect(names()).toEqual(['Never shown']);
    });
});

describe('Do Not Disturb', () => {
    test('lets only a critical message show its banner', () => {
        store.setDoNotDisturb(true);
        expect(store.allowsBanner(message('Ordinary'))).toBe(false);
        expect(store.allowsBanner(message('Critical', { critical: true }))).toBe(true);
    });

    test('is remembered by the browser', () => {
        store.setDoNotDisturb(true);
        expect(createNotificationStore().doNotDisturb).toBe(true);
        store.setDoNotDisturb(false);
        expect(createNotificationStore().doNotDisturb).toBe(false);
    });

    test('follows a change in another tab', () => {
        store.start();
        const listener = jest.fn();
        store.subscribe(listener);
        localStorage.setItem(DO_NOT_DISTURB_KEY, 'true');
        window.dispatchEvent(new StorageEvent('storage', { key: DO_NOT_DISTURB_KEY, newValue: 'true' }));
        expect(store.doNotDisturb).toBe(true);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    test('holds for the page when the browser keeps nothing', () => {
        const write = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new Error('blocked');
        });
        store.setDoNotDisturb(true);
        write.mockRestore();
        expect(store.doNotDisturb).toBe(true);
    });
});

test('a listener hears each change until it is taken off', () => {
    const listener = jest.fn();
    const stop = store.subscribe(listener);
    const entry = listed('A');
    const heard = listener.mock.calls.length;
    expect(heard).toBeGreaterThan(0);
    stop();
    entry.dismiss();
    expect(listener).toHaveBeenCalledTimes(heard);
});
