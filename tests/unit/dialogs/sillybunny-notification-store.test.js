/**
 * @jest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { MESSAGE, NOTIFICATION_LIMIT, createNotificationStore, repeats, wordsOf } from '../../../public/scripts/sillybunny-toast-notification.js';

const DO_NOT_DISTURB_KEY = 'sb-do-not-disturb';

let store;

/** A message as the queue raises it: a card that toastr built, and what the store needs to know of it. */
function message(name, { type = 'error', text = `${name} text`, button = '', ...rest } = {}) {
    const element = document.createElement('div');
    element.className = `toast toast-${type}`;
    element.innerHTML = `<div class="toast-title">${name}</div><div class="toast-message">${text}${button}</div>`;
    const entry = { element, type, options: {}, state: MESSAGE.WAITING, critical: false, routine: false, hasCallbacks: false, ...rest };
    entry.words = wordsOf(entry);
    entry.dismiss = jest.fn(() => {
        entry.state = MESSAGE.LEAVING;
        entry.goesTo = MESSAGE.GONE;
        store.remove(element, () => {
            entry.state = MESSAGE.GONE;
            store.forget(element);
            element.remove();
        });
    });
    return entry;
}

function enter(entry) {
    entry.state = MESSAGE.LISTED;
    store.enter(entry.element);
}

/** Raises a message that gets no banner, or whose banner is over. */
function listed(name, options) {
    const entry = message(name, options);
    store.raise(entry);
    enter(entry);
    return entry;
}

const names = () => store.entries.map(({ entry }) => entry.element.querySelector('.toast-title').textContent);
const cards = () => [...store.list.children].map(card => card.querySelector('.toast-title').textContent);
/** An open list that draws an entry as soon as it arrives. */
const view = () => ({ arrive: jest.fn(drawIn), leave: jest.fn((element, remove) => remove()), close: jest.fn() });

function drawIn(record) {
    store.placeInOrder(record);
    record.seen = true;
}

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

        enter(slow);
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
        enter(older);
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

    test('lose the oldest one that is not critical when the list is full, and never the newest of these', () => {
        store = createNotificationStore({ limit: 3 });
        listed('Critical 1', { critical: true });
        listed('A');
        listed('B');
        listed('Critical 2', { critical: true });
        expect(names()).toEqual(['Critical 2', 'B', 'Critical 1']);
        listed('Critical 3', { critical: true });
        listed('Critical 4', { critical: true });
        expect(names()).toEqual(['Critical 4', 'Critical 3', 'Critical 2', 'B', 'Critical 1']);
        listed('C');
        expect(names()).toEqual(['C', 'Critical 4', 'Critical 3', 'Critical 2', 'Critical 1']);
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

    test('are looked through when a caller removes a card, from the list or on its way there', async () => {
        const findLost = jest.fn();
        store = createNotificationStore({ findLost });
        const entry = listed('Failed');
        const holder = document.createElement('div');
        store.panel.append(holder);
        store.watchHolder(holder);
        holder.append(listed('On its way').element);
        await Promise.resolve();
        findLost.mockClear();
        entry.element.remove();
        await Promise.resolve();
        expect(findLost).toHaveBeenCalledTimes(1);
        holder.firstElementChild.remove();
        await Promise.resolve();
        expect(findLost).toHaveBeenCalledTimes(2);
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
        ['an error with the same words', {}, {}, true],
        ['an info message without an action', { type: 'info' }, {}, true],
        ['a critical error of an ordinary one', {}, { critical: true }, true],
        ['an ordinary error of a critical one', { critical: true }, { critical: false }, false],
        ['a critical error with a button, which can be about another thing', { critical: true, button }, {}, false],
        ['an info message with a button', { type: 'info', button }, {}, false],
        ['a warning with a link', { type: 'warning', button: '<a href="#">Retry</a>' }, {}, false],
        ['a success message whose caller hears of it', { type: 'success', hasCallbacks: true }, {}, false],
        ['another text about the same', { about: 'x' }, { text: 'Saved' }, true],
        ['an ordinary error about the same as a critical one', { about: 'x', critical: true }, { critical: false }, true],
        ['the same words about another thing', { about: 'x' }, { about: 'y' }, false],
        ['the same words about a thing that the older one does not name', {}, { about: 'x' }, false],
    ])('%s', (name, options, changes, isRepeat) => {
        expect(repeats(message('Chat not saved', { ...options, ...changes }), message('Chat not saved', options))).toBe(isRepeat);
    });

    test('has the same kind, title and text', () => {
        const older = message('Chat not saved');
        for (const other of [
            message('Chat not saved', { type: 'warning' }),
            message('Settings not saved', { text: 'Chat not saved text' }),
            message('Chat not saved', { text: 'Another reason' }),
        ]) {
            expect(repeats(other, older)).toBe(false);
        }
    });

    test('is of the older card as it is now, and not of one that is on its way out or that another message has replaced', () => {
        const [older, newer] = [message('Chat not saved'), message('Chat not saved')];
        older.element.querySelector('.toast-message').innerHTML += button;
        expect(repeats(newer, older)).toBe(false);
        older.element.querySelector('button').remove();
        expect(repeats(newer, older)).toBe(true);
        expect(repeats(newer, { ...older, isReplaced: true })).toBe(false);
        expect(repeats(newer, { ...older, state: MESSAGE.LEAVING, goesTo: MESSAGE.LISTED })).toBe(true);
        expect(repeats(newer, { ...older, state: MESSAGE.LEAVING, goesTo: MESSAGE.GONE })).toBe(false);
    });
});

describe('the indicator', () => {
    test('shows an entry that the list has not shown, and not a banner that is still to come', () => {
        const entry = message('Failed');
        expect(store.indicator).toBe('none');
        store.raise(entry);
        expect(store.indicator).toBe('none');
        enter(entry);
        expect(store.indicator).toBe('unseen');
    });

    test('goes when the list opens, and comes back for an entry that the list has not drawn', () => {
        listed('A');
        const open = view();
        store.open(open);
        expect(store.indicator).toBe('none');
        store.close();
        expect(store.indicator).toBe('unseen');

        store.open(open);
        store.entries[0].seen = true;
        listed('While it is open');
        store.close();
        expect(store.indicator).toBe('none');

        store.open(open);
        open.arrive.mockImplementation(record => store.placeInOrder(record));
        listed('It comes as the list closes');
        store.close();
        expect(store.indicator).toBe('unseen');

        store.entries.forEach((record) => { record.seen = true; });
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
                enter(entry);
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
        expect(open.leave).toHaveBeenCalledWith(entry.element, remove, { animate: true, next: null });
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
        const newest = listed('Newest');
        expect(open.leave).toHaveBeenCalledWith(oldest.element, expect.any(Function), { animate: false, next: newest.element });
        expect(names()).toEqual(['Newest']);
    });

    test('hears which entry follows the one that goes: the next, or the one before it', () => {
        const open = view();
        store.open(open);
        const [third, second, first] = ['Third', 'Second', 'First'].map(name => listed(name));
        const nextOf = (entry) => {
            entry.dismiss();
            return open.leave.mock.calls.at(-1)[2].next;
        };
        expect(nextOf(second)).toBe(third.element);
        expect(nextOf(third)).toBe(first.element);
        expect(nextOf(first)).toBeNull();
    });

    test('drops a routine message whose banner had shown as it closes, and keeps one that never had a banner', () => {
        listed('Shown', { type: 'info', routine: true, bannered: true });
        listed('Never shown', { type: 'info', routine: true });
        store.open(view());
        expect(names()).toEqual(['Never shown', 'Shown']);
        const listener = jest.fn(() => store.indicator);
        store.subscribe(listener);
        store.close();
        expect(names()).toEqual(['Never shown']);
        expect(listener).toHaveLastReturnedWith('unseen');
    });
});

describe('Do Not Disturb', () => {
    test('lets only a critical message show its banner', () => {
        store.setDoNotDisturb(true);
        expect(store.allowsBanner(message('Ordinary'))).toBe(false);
        expect(store.allowsBanner(message('Critical', { critical: true }))).toBe(true);
    });

    test('retires the ordinary banners as it comes on, here or in another tab, and not as it goes off', () => {
        const retired = [];
        store = createNotificationStore({ retireBanner: entry => retired.push(entry) });
        store.start();
        const [first, second] = [message('Shown', { state: MESSAGE.SHOWN }), message('Waiting')];
        [first, second, message('Critical', { critical: true }), message('Leaving', { state: MESSAGE.LEAVING })].forEach(store.raise);
        listed('Listed');
        store.setDoNotDisturb(true);
        expect(retired).toEqual([first, second]);
        store.setDoNotDisturb(false);
        expect(retired).toHaveLength(2);
        localStorage.setItem(DO_NOT_DISTURB_KEY, 'true');
        window.dispatchEvent(new StorageEvent('storage', { key: DO_NOT_DISTURB_KEY, newValue: 'true' }));
        expect(retired).toHaveLength(4);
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
