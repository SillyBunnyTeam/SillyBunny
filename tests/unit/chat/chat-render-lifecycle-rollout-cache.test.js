/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY,
    CHAT_RENDER_LIFECYCLE_ROUTE,
    createChatRenderLifecycleRolloutCache,
} from '../../../public/scripts/chat-render-lifecycle/index.js';

const ROUTE = CHAT_RENDER_LIFECYCLE_ROUTE.BOTTOM_SCROLL;

afterEach(() => {
    jest.restoreAllMocks();
    window.history.replaceState(null, '', '/');
    localStorage.clear();
});

/**
 * Builds a cache over fake dependencies, so a test sees every read and can fire the storage listener.
 * @param {object} [state] Start values of the fake dependencies.
 */
function createFixture({ search = '', storedValue = null } = {}) {
    const location = { search };
    const getItem = jest.fn(() => storedValue);
    const listeners = [];
    const cache = createChatRenderLifecycleRolloutCache({
        location,
        storage: { getItem },
        target: { addEventListener: (type, listener) => listeners.push([type, listener]) },
    });

    return {
        cache,
        location,
        getItem,
        listeners,
        setStoredValue: (value) => { storedValue = value; },
        fireStorage: (event) => listeners.find(([type]) => type === 'storage')[1](event),
    };
}

describe('chat render lifecycle rollout cache', () => {
    test('a route is on by default and off for an unknown route or no route', () => {
        const { cache } = createFixture();

        expect(cache.isEnabled(ROUTE)).toBe(true);
        expect(cache.isEnabled('not-a-route')).toBe(false);
        expect(cache.isEnabled(null)).toBe(false);
        expect(cache.isEnabled()).toBe(false);
    });

    test('the storage value switches the lifecycle off, or on for a route that has no default', () => {
        expect(createFixture({ storedValue: 'false' }).cache.isEnabled(ROUTE)).toBe(false);
        expect(createFixture({ storedValue: '0' }).cache.isEnabled(ROUTE)).toBe(false);
        expect(createFixture({ storedValue: '1' }).cache.isEnabled('not-a-route')).toBe(true);
        expect(createFixture({ storedValue: 'garbage' }).cache.isEnabled(ROUTE)).toBe(true);
    });

    test('the query value wins over the storage value', () => {
        const queryOff = createFixture({ search: `?${CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY}=false`, storedValue: 'true' });
        expect(queryOff.cache.isEnabled(ROUTE)).toBe(false);

        const queryOn = createFixture({ search: `?${CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY}=1`, storedValue: 'false' });
        expect(queryOn.cache.isEnabled(ROUTE)).toBe(true);
    });

    test('50 checks of two routes read the storage key once', () => {
        const { cache, getItem } = createFixture({ storedValue: 'false' });

        for (let i = 0; i < 50; i++) {
            cache.isEnabled(ROUTE);
            cache.isEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.STREAM_PROGRESS);
        }

        expect(getItem).toHaveBeenCalledTimes(1);
        expect(getItem).toHaveBeenCalledWith(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY);
    });

    test('the query string is parsed once per distinct search, however often a route is checked', () => {
        const parse = jest.spyOn(globalThis, 'URLSearchParams');
        const { cache, location } = createFixture({ search: `?${CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY}=false` });

        for (let i = 0; i < 20; i++) {
            cache.isEnabled(ROUTE);
        }
        expect(parse).toHaveBeenCalledTimes(1);

        location.search = '?other=1';
        cache.isEnabled(ROUTE);
        cache.isEnabled(ROUTE);
        expect(parse).toHaveBeenCalledTimes(2);
    });

    test('a changed location.search drops the route memo, so the next check sees the new query', () => {
        const { cache, location } = createFixture();
        expect(cache.isEnabled(ROUTE)).toBe(true);

        location.search = `?${CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY}=false`;
        expect(cache.isEnabled(ROUTE)).toBe(false);

        location.search = '';
        expect(cache.isEnabled(ROUTE)).toBe(true);
    });

    test('a changed storage value is not seen until a storage event for the key arrives', () => {
        const { cache, setStoredValue, fireStorage, getItem } = createFixture();
        expect(cache.isEnabled(ROUTE)).toBe(true);

        setStoredValue('false');
        expect(cache.isEnabled(ROUTE)).toBe(true);

        fireStorage({ key: 'some.other.key' });
        expect(cache.isEnabled(ROUTE)).toBe(true);
        expect(getItem).toHaveBeenCalledTimes(1);

        fireStorage({ key: CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY });
        expect(cache.isEnabled(ROUTE)).toBe(false);
        expect(getItem).toHaveBeenCalledTimes(2);
    });

    test.each([
        { label: 'a null key', event: { key: null } },
        { label: 'an empty key', event: { key: '' } },
        { label: 'no key', event: {} },
        { label: 'no event', event: undefined },
    ])('$label in a storage event invalidates the cache', ({ event }) => {
        const { cache, setStoredValue, fireStorage } = createFixture();
        expect(cache.isEnabled(ROUTE)).toBe(true);

        setStoredValue('false');
        fireStorage(event);

        expect(cache.isEnabled(ROUTE)).toBe(false);
    });

    test('a storage read that throws yields the default', () => {
        const getItem = jest.fn(() => { throw new Error('storage is blocked'); });
        const cache = createChatRenderLifecycleRolloutCache({ location: { search: '' }, storage: { getItem }, target: {} });

        expect(cache.isEnabled(ROUTE)).toBe(true);
        expect(cache.isEnabled(ROUTE)).toBe(true);
        expect(getItem).toHaveBeenCalledTimes(1);
    });

    test('a query string that cannot be parsed yields the default', () => {
        const parse = jest.spyOn(globalThis, 'URLSearchParams').mockImplementation(() => { throw new TypeError('bad query'); });
        const cache = createChatRenderLifecycleRolloutCache({ location: { search: '?broken' }, storage: { getItem: () => null }, target: {} });

        expect(cache.isEnabled(ROUTE)).toBe(true);
        expect(parse).toHaveBeenCalled();
    });

    test('reset drops the cached query, storage value and route memo', () => {
        const { cache, setStoredValue, getItem } = createFixture();
        expect(cache.isEnabled(ROUTE)).toBe(true);

        setStoredValue('false');
        cache.reset();

        expect(cache.isEnabled(ROUTE)).toBe(false);
        expect(getItem).toHaveBeenCalledTimes(2);
    });

    test('creating the cache registers one storage listener and does not set the global reset function', () => {
        delete globalThis.__sbResetChatRenderLifecycleRolloutCache;
        const { listeners } = createFixture();

        expect(listeners.map(([type]) => type)).toEqual(['storage']);
        expect(globalThis.__sbResetChatRenderLifecycleRolloutCache).toBeUndefined();
    });

    test('the storage listener is bound to the target it was added to, so a real event target works', () => {
        const target = new window.EventTarget();
        const storage = { value: null, getItem() { return this.value; } };
        const cache = createChatRenderLifecycleRolloutCache({ location: { search: '' }, storage, target });
        expect(cache.isEnabled(ROUTE)).toBe(true);

        storage.value = 'false';
        target.dispatchEvent(Object.assign(new window.Event('storage'), { key: CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY }));

        expect(cache.isEnabled(ROUTE)).toBe(false);
    });

    test('without injected dependencies the cache reads the global location, storage and listener at the time of the call', () => {
        delete globalThis.__sbResetChatRenderLifecycleRolloutCache;
        const addListener = jest.spyOn(window, 'addEventListener');
        const cache = createChatRenderLifecycleRolloutCache();
        const storageRegistration = addListener.mock.calls.find(([type]) => type === 'storage');
        try {
            expect(storageRegistration).toBeDefined();
            expect(globalThis.__sbResetChatRenderLifecycleRolloutCache).toBeUndefined();
            expect(cache.isEnabled(ROUTE)).toBe(true);

            localStorage.setItem(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY, 'false');
            window.dispatchEvent(new window.StorageEvent('storage', { key: CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY }));
            expect(cache.isEnabled(ROUTE)).toBe(false);

            window.history.replaceState(null, '', `/?${CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY}=true`);
            expect(cache.isEnabled(ROUTE)).toBe(true);
        } finally {
            if (storageRegistration) {
                window.removeEventListener(storageRegistration[0], storageRegistration[1], storageRegistration[2]);
            }
        }
    });

    test('a target without addEventListener still gives a working cache', () => {
        const cache = createChatRenderLifecycleRolloutCache({ location: { search: '' }, storage: { getItem: () => null }, target: {} });

        expect(cache.isEnabled(ROUTE)).toBe(true);
    });
});
