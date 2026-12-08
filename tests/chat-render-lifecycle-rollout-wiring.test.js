/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY } from '../public/scripts/chat-render-lifecycle/index.js';
import {
    cleanupChatScrollRuntime,
    createChatScrollRuntime,
    installScrollGeometry,
    makeChatMessage,
} from './util/chat-scroll-runtime.js';

afterEach(() => {
    jest.useRealTimers();
    cleanupChatScrollRuntime();
    jest.restoreAllMocks();
});

/**
 * Starts a desktop runtime with the view away from the bottom. The bottom-scroll route is the probe: with the
 * lifecycle on, `scrollChatToBottom` honours `isNearBottom: false` and does not scroll; the legacy path ignores
 * the hint and scrolls.
 * @param {object} [options] Extra `createChatScrollRuntime` options.
 */
async function startRolloutProbe(options = {}) {
    const runtime = await createChatScrollRuntime({ isMobile: false, ...options });
    const geom = installScrollGeometry(document.getElementById('chat'), { scrollHeight: 2000, clientHeight: 500, scrollTop: 300 });

    /** @returns {'lifecycle'|'legacy'} The path that the bottom-scroll route took. */
    const probeRoute = () => {
        const writesBefore = geom.writes.length;
        runtime.script.scrollChatToBottom({ isNearBottom: false });
        return geom.writes.length > writesBefore ? 'legacy' : 'lifecycle';
    };
    return { runtime, geom, probeRoute };
}

function dispatchStorageEvent(key) {
    window.dispatchEvent(new window.StorageEvent('storage', key === undefined ? {} : { key }));
}

// Longer than the last chat-load settle timer (2400 ms), so that no timer of the load is left pending.
const LOAD_TIMERS_DONE_MS = 3000;

describe('chat render lifecycle rollout switch through script.js', () => {
    test('the lifecycle is on when nothing is set', async () => {
        const { probeRoute } = await startRolloutProbe();

        expect(probeRoute()).toBe('lifecycle');
    });

    test('the device-local storage key turns the lifecycle off', async () => {
        const { probeRoute } = await startRolloutProbe({ rolloutEnabled: false });

        expect(probeRoute()).toBe('legacy');
    });

    test.each(['false', '0'])('the query parameter %s turns the lifecycle off', async (value) => {
        const { probeRoute } = await startRolloutProbe({ rolloutQuery: value });

        expect(probeRoute()).toBe('legacy');
    });

    test('the query parameter wins over the storage key in both directions', async () => {
        const forcedOn = await startRolloutProbe({ rolloutEnabled: false, rolloutQuery: 'true' });
        expect(forcedOn.probeRoute()).toBe('lifecycle');

        const forcedOff = await startRolloutProbe({ rolloutEnabled: true, rolloutQuery: 'false' });
        expect(forcedOff.probeRoute()).toBe('legacy');
    });

    test('a changed query string is noticed on the next check', async () => {
        const { probeRoute } = await startRolloutProbe();
        expect(probeRoute()).toBe('lifecycle');

        window.history.replaceState(null, '', `/?${CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY}=false`);
        expect(probeRoute()).toBe('legacy');

        window.history.replaceState(null, '', '/');
        expect(probeRoute()).toBe('lifecycle');
    });

    test('a storage change is not seen until a storage event for the key arrives', async () => {
        const { probeRoute } = await startRolloutProbe();
        expect(probeRoute()).toBe('lifecycle');

        localStorage.setItem(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY, 'false');
        expect(probeRoute()).toBe('lifecycle');

        dispatchStorageEvent('some.other.key');
        expect(probeRoute()).toBe('lifecycle');

        dispatchStorageEvent(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY);
        expect(probeRoute()).toBe('legacy');
    });

    test.each([
        { label: 'a storage event without a key', key: undefined },
        { label: 'a cleared storage event with an empty key', key: '' },
    ])('$label invalidates the cache', async ({ key }) => {
        const { probeRoute } = await startRolloutProbe();
        expect(probeRoute()).toBe('lifecycle');

        localStorage.setItem(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY, 'false');
        dispatchStorageEvent(key);

        expect(probeRoute()).toBe('legacy');
    });

    test('the storage key is read once between invalidations, across many checks of several routes', async () => {
        const { runtime, probeRoute } = await startRolloutProbe();
        jest.useFakeTimers();
        runtime.script.chat.push(makeChatMessage(0), makeChatMessage(1));
        dispatchStorageEvent(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY);
        const getItem = jest.spyOn(Storage.prototype, 'getItem');

        for (let i = 0; i < 50; i++) {
            probeRoute();
        }
        const printing = runtime.script.printMessages();
        await jest.advanceTimersByTimeAsync(LOAD_TIMERS_DONE_MS);
        await printing;
        for (let i = 0; i < 50; i++) {
            probeRoute();
        }

        const keyReads = getItem.mock.calls.filter(([key]) => key === CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY);
        expect(keyReads).toHaveLength(1);
    });

    test('the reset function stays on globalThis and drops the cache', async () => {
        const { probeRoute } = await startRolloutProbe();
        expect(probeRoute()).toBe('lifecycle');
        localStorage.setItem(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY, 'false');

        expect(typeof globalThis.__sbResetChatRenderLifecycleRolloutCache).toBe('function');
        globalThis.__sbResetChatRenderLifecycleRolloutCache();

        expect(probeRoute()).toBe('legacy');
    });
});
