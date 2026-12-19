/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect -- Playwright does not recognize Jest test callbacks. */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createDraftStore } from '../../../public/scripts/sillybunny-roleplay-draft-store.js';

/** The key and the numbers that the store documents. A change of one of them is a change of what a tab keeps, so the test pins it. */
const STORAGE_KEY = 'sb_roleplay_drafts';
const WRITE_DELAY_MS = 1000;
const LIMITS = { entries: 24, characters: 200_000 };

const stored = () => JSON.parse(sessionStorage.getItem(STORAGE_KEY));

/** The store of the next page of the tab, which reads the real sessionStorage of jsdom. */
const openStore = (account = 'user-a') => createDraftStore({ account: () => account });

let setItem;

beforeEach(() => {
    jest.useFakeTimers();
    sessionStorage.clear();
    setItem = jest.spyOn(Storage.prototype, 'setItem');
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('a stored draft', () => {
    test('is read back by the next page, which is a store over the same storage', () => {
        const store = openStore();
        store.set('composer', 'c:a.png:chat 1', { text: 'half a sentence' });
        store.set('edit', 'c:a.png:chat 1', { text: 'edited', mes: 4, base: 'abc' });
        store.flush();

        const next = openStore();
        expect(next.get('composer', 'c:a.png:chat 1')).toMatchObject({ text: 'half a sentence' });
        expect(next.get('edit', 'c:a.png:chat 1')).toMatchObject({ text: 'edited', mes: 4, base: 'abc' });
        expect(next.get('composer', 'c:a.png:other chat')).toBeNull();
    });

    test('is one entry for each kind and chat: a second set replaces the first', () => {
        const store = openStore();
        store.set('composer', 'chat', { text: 'one' });
        store.set('composer', 'chat', { text: 'two' });
        store.flush();

        expect(stored().entries).toHaveLength(1);
        expect(store.get('composer', 'chat').text).toBe('two');
    });

    test('goes when it is removed, and the key with it when it was the last', () => {
        const store = openStore();
        store.set('composer', 'chat', { text: 'one' });
        store.flush();
        store.remove('composer', 'chat');

        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
        expect(openStore().get('composer', 'chat')).toBeNull();
    });

    test('is dropped when the text is empty or only blanks', () => {
        const store = openStore();
        store.set('composer', 'chat', { text: 'one' });
        store.flush();
        store.set('composer', 'chat', { text: ' \n ' });
        store.flush();

        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    });

    test('does not come back from storage that holds something else', () => {
        for (const raw of ['not json', '[]', '{"v":2,"entries":[]}', '{"v":1,"entries":[{"kind":"composer"},"x",7,{"kind":"edit","chat":"c","text":4}]}']) {
            sessionStorage.setItem(STORAGE_KEY, raw);
            const store = openStore();
            expect(store.get('composer', 'c')).toBeNull();
            expect(store.get('edit', 'c')).toBeNull();
        }
    });
});

describe('a tab that another account logs in to', () => {
    test('gives it none of the drafts, and drops them from the storage', () => {
        const store = openStore('user-a');
        store.set('composer', 'chat', { text: 'of the first account' });
        store.flush();

        const next = openStore('user-b');

        expect(next.get('composer', 'chat')).toBeNull();
        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    });
});

describe('the writes', () => {
    test('wait for the delay, and many changes in that time are one write of the last one', () => {
        const store = openStore();
        for (const text of ['h', 'he', 'hel', 'hell', 'hello']) {
            store.set('composer', 'chat', { text });
        }
        expect(setItem).not.toHaveBeenCalled();

        jest.advanceTimersByTime(WRITE_DELAY_MS);

        expect(setItem).toHaveBeenCalledTimes(1);
        expect(stored().entries[0].text).toBe('hello');
    });

    test('come once in the delay while the user types on: a key does not put the write off', () => {
        const store = openStore();
        store.set('composer', 'chat', { text: 'h' });
        jest.advanceTimersByTime(WRITE_DELAY_MS - 1);
        store.set('composer', 'chat', { text: 'he' });
        jest.advanceTimersByTime(1);
        expect(stored().entries[0].text).toBe('he');

        store.set('composer', 'chat', { text: 'hel' });
        jest.advanceTimersByTime(WRITE_DELAY_MS);
        expect(stored().entries[0].text).toBe('hel');
        expect(setItem).toHaveBeenCalledTimes(2);
    });

    test('do not happen when the text did not change', () => {
        const store = openStore();
        store.set('composer', 'chat', { text: 'same' });
        store.flush();
        setItem.mockClear();

        store.set('composer', 'chat', { text: 'same' });
        jest.advanceTimersByTime(WRITE_DELAY_MS * 3);
        store.flush();

        expect(setItem).not.toHaveBeenCalled();
    });

    test('do not happen for a page that only read the storage', () => {
        const store = openStore();
        store.set('composer', 'chat', { text: 'kept' });
        store.flush();
        setItem.mockClear();

        const next = openStore();
        next.get('composer', 'chat');
        next.set('composer', 'chat', { text: 'kept' });
        next.flush();
        jest.advanceTimersByTime(WRITE_DELAY_MS * 3);

        expect(setItem).not.toHaveBeenCalled();
    });

    test('of a removal happen at once, so that a sent message cannot come back from a timer that did not fire', () => {
        const store = openStore();
        store.set('composer', 'chat', { text: 'sent' });
        store.flush();
        store.set('composer', 'chat', { text: 'sent, and more' });
        store.remove('composer', 'chat');

        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
        jest.advanceTimersByTime(WRITE_DELAY_MS * 3);
        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    });

    test('leave a draft alone that a blocked storage cannot take, and the page goes on', () => {
        setItem.mockImplementation(() => {
            throw new DOMException('full', 'QuotaExceededError');
        });
        const store = openStore();
        store.set('composer', 'chat', { text: 'in memory only' });

        expect(() => store.flush()).not.toThrow();
        expect(store.get('composer', 'chat').text).toBe('in memory only');
    });
});

describe('the limits', () => {
    test('keep the newest entries, and drop the oldest first', () => {
        const store = openStore();
        for (let index = 0; index < LIMITS.entries + 5; index++) {
            store.set('composer', `chat ${index}`, { text: `text ${index}` });
        }
        store.flush();

        const chats = stored().entries.map(entry => entry.chat);
        expect(chats).toHaveLength(LIMITS.entries);
        expect(chats[0]).toBe('chat 5');
        expect(chats.at(-1)).toBe(`chat ${LIMITS.entries + 4}`);
        expect(store.get('composer', 'chat 0')).toBeNull();
    });

    test('count a draft that was set again as the newest', () => {
        const store = openStore();
        for (let index = 0; index < LIMITS.entries; index++) {
            store.set('composer', `chat ${index}`, { text: 'x' });
        }
        store.set('composer', 'chat 0', { text: 'typed again' });
        store.set('composer', 'new chat', { text: 'x' });
        store.flush();

        expect(store.get('composer', 'chat 0')).not.toBeNull();
        expect(store.get('composer', 'chat 1')).toBeNull();
    });

    test('keep the stored text under the size cap, and drop the oldest first', () => {
        const store = openStore();
        const big = 'x'.repeat(Math.floor(LIMITS.characters / 3));
        store.set('composer', 'first', { text: big });
        store.set('composer', 'second', { text: big });
        store.set('composer', 'third', { text: big });
        store.set('composer', 'fourth', { text: big });
        store.flush();

        expect(sessionStorage.getItem(STORAGE_KEY).length).toBeLessThanOrEqual(LIMITS.characters);
        expect(store.get('composer', 'first')).toBeNull();
        expect(store.get('composer', 'fourth')).not.toBeNull();
    });

    test('drop a draft that is larger than the whole cap, and keep the others', () => {
        const store = openStore();
        store.set('composer', 'first', { text: 'small' });
        store.set('edit', 'first', { text: 'small edit', mes: 1 });
        // The cap counts the stored JSON, where a line break takes two characters.
        store.set('composer', 'second', { text: '\n'.repeat(LIMITS.characters / 2) + 'x' });
        store.flush();

        expect(stored().entries.map(entry => entry.text)).toEqual(['small', 'small edit']);
    });

    test('store no draft that is larger than the whole cap, rather than a cut one, and drop its earlier text', () => {
        const store = openStore();
        store.set('composer', 'chat', { text: 'small' });
        store.flush();
        store.set('composer', 'chat', { text: 'x'.repeat(LIMITS.characters + 1) });
        store.flush();

        expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    });
});
