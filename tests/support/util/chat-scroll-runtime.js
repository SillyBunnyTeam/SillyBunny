/* global globalThis */
import { expect, jest } from '@jest/globals';
import { CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY } from '../../../public/scripts/chat-render-lifecycle/index.js';
import { importScriptModule } from './script-harness.js';

const CHAT_SCROLL_DOM = `
    <select id="main_api"><option value="openai" selected>openai</option></select>
    <div id="top-bar"></div>
    <div id="sheld">
        <div id="chat_wrapper">
            <div id="chat"></div>
        </div>
        <div id="form_sheld">
            <div id="send_form">
                <textarea id="send_textarea"></textarea>
                <div id="send_but"></div>
                <div id="mes_stop" style="display: none;"></div>
            </div>
        </div>
    </div>
    <div id="message_template" hidden>
        <div class="mes">
            <div class="mes_block">
                <div class="ch_name"><span class="name_text"></span></div>
                <div class="mes_text"></div>
                <div class="mes_timer"></div>
                <div class="tokenCounterDisplay"></div>
            </div>
            <div class="swipe_left"></div>
            <div class="swipe_right"></div>
            <div class="swipes-counter"></div>
            <button class="mes_swipe_picker" type="button"></button>
            <button class="mes_delete_add_swipe" type="button"></button>
        </div>
    </div>
`;

/**
 * Gives a jsdom element scroll geometry that behaves like a browser: `scrollTop` is clamped to the
 * scrollable range, and every write made by the code under test is logged with the fake clock.
 * Writes that a test makes through `setScrollTop` are the reader moving the view and are not logged.
 * @param {HTMLElement} el Scroll container.
 * @param {{scrollHeight?: number, clientHeight?: number, scrollTop?: number}} [geometry] Start geometry.
 */
export function installScrollGeometry(el, { scrollHeight = 2000, clientHeight = 500, scrollTop = 1500 } = {}) {
    const state = { scrollHeight, clientHeight, scrollTop };
    const writes = [];
    const maxScrollTop = () => Math.max(0, state.scrollHeight - state.clientHeight);
    const clampTop = (value) => Math.min(Math.max(Number(value), 0), maxScrollTop());

    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => state.scrollHeight });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => state.clientHeight });
    Object.defineProperty(el, 'scrollTop', {
        configurable: true,
        get: () => state.scrollTop,
        set: (value) => {
            writes.push({ at: Date.now(), kind: 'set', requested: Number(value) });
            state.scrollTop = clampTop(value);
        },
    });
    el.scrollTo = jest.fn((arg1, arg2) => {
        const top = typeof arg1 === 'object' && arg1 !== null ? arg1.top : arg2;
        writes.push({ at: Date.now(), kind: 'scrollTo', requested: Number(top), behavior: arg1?.behavior });
        if (Number.isFinite(Number(top))) {
            state.scrollTop = clampTop(top);
        }
    });

    return {
        writes,
        getScrollTop: () => state.scrollTop,
        setScrollTop: (value) => { state.scrollTop = clampTop(value); },
        setScrollHeight: (value) => { state.scrollHeight = value; },
        setClientHeight: (value) => { state.clientHeight = value; },
        bottom: () => maxScrollTop(),
        /** Writes made at or after `since` (fake-clock milliseconds). */
        writesSince: (since) => writes.filter(write => write.at >= since),
    };
}

/**
 * Wraps the window timer and frame functions during init so startup handles can be cleared at teardown,
 * and so timer refs captured during init (such as `createMobileViewportObserver`'s default `setTimeoutRef`)
 * forward to any fake timer or spy installed after `finishInit()`.
 * Once `finishInit()` swaps the non-forwarding tracking wrappers onto `window`, post-init spies wrap the
 * tracking wrappers without recursing through the init forwarders.
 * @returns {{finishInit: () => void, release: () => void}}
 */
function trackRealTimers() {
    const original = {
        setTimeout: window.setTimeout,
        clearTimeout: window.clearTimeout,
        requestAnimationFrame: window.requestAnimationFrame,
        cancelAnimationFrame: window.cancelAnimationFrame,
    };
    const timeouts = new Set();
    const frames = new Set();
    let released = false;

    const trackSetTimeout = (callback, delay, ...args) => {
        if (released) {
            return original.setTimeout.call(window, callback, delay, ...args);
        }
        const id = original.setTimeout.call(window, (...callbackArgs) => {
            timeouts.delete(id);
            return callback(...callbackArgs);
        }, delay, ...args);
        timeouts.add(id);
        return id;
    };
    const trackClearTimeout = (id) => {
        timeouts.delete(id);
        return original.clearTimeout.call(window, id);
    };
    const trackRequestAnimationFrame = (callback) => {
        if (released) {
            return original.requestAnimationFrame.call(window, callback);
        }
        const id = original.requestAnimationFrame.call(window, (...callbackArgs) => {
            frames.delete(id);
            return callback(...callbackArgs);
        });
        frames.add(id);
        return id;
    };
    const trackCancelAnimationFrame = (id) => {
        frames.delete(id);
        return original.cancelAnimationFrame.call(window, id);
    };

    const dispatchSetTimeout = (callback, delay, ...args) => {
        if (!released && window.setTimeout !== dispatchSetTimeout && window.setTimeout !== trackSetTimeout) {
            return window.setTimeout(callback, delay, ...args);
        }
        return trackSetTimeout(callback, delay, ...args);
    };
    const dispatchClearTimeout = (id) => {
        if (timeouts.delete(id)) {
            return original.clearTimeout.call(window, id);
        }
        if (!released && window.clearTimeout !== dispatchClearTimeout && window.clearTimeout !== trackClearTimeout) {
            return window.clearTimeout(id);
        }
        return original.clearTimeout.call(window, id);
    };
    const dispatchRequestAnimationFrame = (callback) => {
        if (!released && window.requestAnimationFrame !== dispatchRequestAnimationFrame && window.requestAnimationFrame !== trackRequestAnimationFrame) {
            return window.requestAnimationFrame(callback);
        }
        return trackRequestAnimationFrame(callback);
    };
    const dispatchCancelAnimationFrame = (id) => {
        if (frames.delete(id)) {
            return original.cancelAnimationFrame.call(window, id);
        }
        if (!released && window.cancelAnimationFrame !== dispatchCancelAnimationFrame && window.cancelAnimationFrame !== trackCancelAnimationFrame) {
            return window.cancelAnimationFrame(id);
        }
        return original.cancelAnimationFrame.call(window, id);
    };

    window.setTimeout = dispatchSetTimeout;
    window.clearTimeout = dispatchClearTimeout;
    window.requestAnimationFrame = dispatchRequestAnimationFrame;
    window.cancelAnimationFrame = dispatchCancelAnimationFrame;

    return {
        finishInit() {
            if (released) {
                return;
            }
            if (window.setTimeout === dispatchSetTimeout) {
                window.setTimeout = trackSetTimeout;
            }
            if (window.clearTimeout === dispatchClearTimeout) {
                window.clearTimeout = trackClearTimeout;
            }
            if (window.requestAnimationFrame === dispatchRequestAnimationFrame) {
                window.requestAnimationFrame = trackRequestAnimationFrame;
            }
            if (window.cancelAnimationFrame === dispatchCancelAnimationFrame) {
                window.cancelAnimationFrame = trackCancelAnimationFrame;
            }
        },
        release() {
            released = true;
            for (const id of timeouts) {
                original.clearTimeout.call(window, id);
            }
            for (const id of frames) {
                original.cancelAnimationFrame.call(window, id);
            }
            timeouts.clear();
            frames.clear();
            if (window.setTimeout === dispatchSetTimeout || window.setTimeout === trackSetTimeout) {
                window.setTimeout = original.setTimeout;
            }
            if (window.clearTimeout === dispatchClearTimeout || window.clearTimeout === trackClearTimeout) {
                window.clearTimeout = original.clearTimeout;
            }
            if (window.requestAnimationFrame === dispatchRequestAnimationFrame || window.requestAnimationFrame === trackRequestAnimationFrame) {
                window.requestAnimationFrame = original.requestAnimationFrame;
            }
            if (window.cancelAnimationFrame === dispatchCancelAnimationFrame || window.cancelAnimationFrame === trackCancelAnimationFrame) {
                window.cancelAnimationFrame = original.cancelAnimationFrame;
            }
        },
    };
}

/**
 * Replaces `ResizeObserver` and `IntersectionObserver` with fakes that record what they observe. A test drives a
 * resize with `instance.trigger(entries)`.
 * @returns {{resizeInstances: any[], intersectionInstances: any[], restore: () => void}}
 */
export function installFakeObservers() {
    const resizeInstances = [];
    const intersectionInstances = [];
    const origResizeObserver = globalThis.ResizeObserver;
    const origIntersectionObserver = globalThis.IntersectionObserver;

    class FakeResizeObserver {
        constructor(callback) {
            this.callback = callback;
            this.observed = new Set();
            this.disconnected = false;
            resizeInstances.push(this);
        }
        observe(target) { this.observed.add(target); }
        unobserve(target) { this.observed.delete(target); }
        disconnect() { this.observed.clear(); this.disconnected = true; }
        trigger(entries) { this.callback(entries, this); }
    }
    class FakeIntersectionObserver {
        constructor(callback) {
            this.callback = callback;
            this.observed = new Set();
            this.disconnected = false;
            intersectionInstances.push(this);
        }
        observe(target) { this.observed.add(target); }
        unobserve(target) { this.observed.delete(target); }
        disconnect() { this.observed.clear(); this.disconnected = true; }
    }
    globalThis.ResizeObserver = FakeResizeObserver;
    window.ResizeObserver = FakeResizeObserver;
    globalThis.IntersectionObserver = FakeIntersectionObserver;
    window.IntersectionObserver = FakeIntersectionObserver;

    return {
        resizeInstances,
        intersectionInstances,
        restore() {
            globalThis.ResizeObserver = origResizeObserver;
            window.ResizeObserver = origResizeObserver;
            globalThis.IntersectionObserver = origIntersectionObserver;
            window.IntersectionObserver = origIntersectionObserver;
        },
    };
}

let activeRuntime = null;

/**
 * Imports `public/script.js` in jsdom with the real chat render lifecycle.
 * Callers install fake timers after this resolves, never before, because `script.js` must see the
 * timer functions it calls at run time.
 * @param {object} [options] Options.
 * @param {boolean} [options.rolloutEnabled=true] False sets the device-local kill switch in localStorage.
 * @param {string|null} [options.rolloutQuery=null] Value of the rollout query parameter, when set.
 * @param {boolean} [options.isMobile=true] Result of the mocked `isMobile()`.
 * @param {boolean} [options.narrowViewport=false] Result of `matchMedia('(max-width: 1000px)').matches`.
 * @param {boolean} [options.waifuMode=false] `power_user.waifuMode`.
 * @param {number} [options.chatTruncation=10] `power_user.chat_truncation`.
 * @param {Function} [options.sendOpenAIRequest] Replaces the mocked OpenAI request, for streaming.
 * @param {boolean} [options.stream=false] `oai_settings.stream_openai`.
 * @param {boolean} [options.runReady=true] Runs the init function of `script.js`, which binds the `#chat` listeners.
 * @param {boolean} [options.installVisualViewport=false] Installs a `window.visualViewport` stub.
 * @param {boolean} [options.installObservers=false] Installs fake resize and intersection observers (`resizeInstances` in the result).
 * @param {Array<[string, string, any]>|null} [options.recordListeners=null] Receives `[elementId, type, options]` for every `addEventListener` on `#chat`, `#top-bar` and `#form_sheld`.
 */
export async function createChatScrollRuntime({
    rolloutEnabled = true,
    rolloutQuery = null,
    isMobile = true,
    narrowViewport = false,
    waifuMode = false,
    chatTruncation = 10,
    sendOpenAIRequest,
    stream = false,
    runReady = true,
    installVisualViewport = false,
    installObservers = false,
    recordListeners = null,
} = {}) {
    cleanupChatScrollRuntime();

    if (rolloutEnabled) {
        localStorage.removeItem(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY);
    } else {
        localStorage.setItem(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY, 'false');
    }

    const originalUrl = window.location.href;
    if (rolloutQuery !== null) {
        window.history.replaceState(null, '', `/?${CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY}=${rolloutQuery}`);
    }

    const realTimers = trackRealTimers();
    const fakeObservers = installObservers ? installFakeObservers() : null;
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = jest.fn((query) => ({
        matches: narrowViewport && query === '(max-width: 1000px)',
        media: '',
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
    }));

    const originalVisualViewport = window.visualViewport;
    const visualViewportListeners = { scroll: new Set(), resize: new Set() };
    if (installVisualViewport) {
        Object.defineProperty(window, 'visualViewport', {
            configurable: true,
            value: {
                height: 700,
                offsetTop: 0,
                addEventListener: jest.fn((type, fn) => visualViewportListeners[type]?.add(fn)),
                removeEventListener: jest.fn((type, fn) => visualViewportListeners[type]?.delete(fn)),
            },
        });
    }

    let loaded = null;
    activeRuntime = {
        cleanup() {
            realTimers.release();
            loaded?.cleanup();
            fakeObservers?.restore();
            window.matchMedia = originalMatchMedia;
            if (installVisualViewport) {
                Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport });
            }
            if (rolloutQuery !== null) {
                window.history.replaceState(null, '', originalUrl);
            }
            localStorage.removeItem(CHAT_RENDER_LIFECYCLE_ROLLOUT_KEY);
        },
    };

    try {
        loaded = await importScriptModule({
            dom: CHAT_SCROLL_DOM,
            mocks: {
                'scripts/RossAscends-mods.js': {
                    isMobile: jest.fn(() => isMobile),
                },
                ...(sendOpenAIRequest ? {
                    'scripts/openai.js': {
                        sendOpenAIRequest,
                        prepareOpenAIMessages: jest.fn(async () => [[{ role: 'user', content: 'Hi' }], 10]),
                    },
                } : {}),
            },
        });

        loaded.state.power_user.chat_truncation = chatTruncation;
        loaded.state.power_user.auto_scroll_chat_to_bottom = true;
        loaded.state.power_user.waifuMode = waifuMode;
        loaded.state.oai_settings.stream_openai = stream;
        loaded.state.oai_settings.chat_completion_source = 'openai';
        loaded.state.oai_settings.openai_model = 'gpt-4o';

        if (recordListeners) {
            for (const id of ['chat', 'top-bar', 'form_sheld']) {
                const target = document.getElementById(id);
                const originalAdd = target.addEventListener.bind(target);
                target.addEventListener = (type, listener, listenerOptions) => {
                    recordListeners.push([id, type, listenerOptions]);
                    return originalAdd(type, listener, listenerOptions);
                };
            }
        }

        if (runReady) {
            await loaded.runReady();
            loaded.$('#main_api').val('openai').trigger('change');
        }

        const { script } = loaded;
        script.characters.push({
            name: 'Bunny',
            avatar: 'bunny.png',
            chat: 'render-chat',
            first_mes: 'Hi',
            data: { extensions: {} },
        });
        script.setCharacterId(0);
        script.setCharacterName('Bunny');
        script.setOnlineStatus('connected');

        realTimers.finishInit();
        return { ...loaded, visualViewportListeners, resizeInstances: fakeObservers?.resizeInstances ?? [] };
    } catch (error) {
        cleanupChatScrollRuntime();
        throw error;
    }
}

/** Tears down the runtime that `createChatScrollRuntime` made last. Safe to call twice. */
export function cleanupChatScrollRuntime() {
    activeRuntime?.cleanup();
    activeRuntime = null;
    if (typeof document !== 'undefined') {
        document.body.innerHTML = '';
    }
}

export function makeChatMessage(index, overrides = {}) {
    return { name: 'Bunny', is_user: false, is_system: false, mes: `Message ${index}`, extra: {}, ...overrides };
}

export function fireEvent(target, type) {
    target.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }));
}

/**
 * A streamed reply that the test releases chunk by chunk, so that fake timers decide when each
 * `onProgressStreaming` tick happens. `sendOpenAIRequest` plugs into `createChatScrollRuntime`.
 */
export function createGatedStream() {
    const pending = [];
    let wake = null;
    const release = () => {
        wake?.();
        wake = null;
    };

    return {
        /** Releases one chunk; `text` is the whole reply so far. */
        push(text) {
            pending.push({ text });
            release();
        },
        finish() {
            pending.push(null);
            release();
        },
        sendOpenAIRequest: jest.fn(async () => async function* gatedChunks() {
            for (;;) {
                if (pending.length === 0) {
                    await new Promise(resolve => { wake = resolve; });
                }
                const next = pending.shift();
                if (next === null) {
                    return;
                }
                yield { text: next.text, swipes: [], logprobs: null, toolCalls: [], state: {} };
            }
        }),
    };
}

/**
 * Loads a chat of six messages with `printMessages` under fake timers, and returns the fake-clock time at
 * which the load ended, which is when the six settle timers were queued.
 * @param {object} [options] Extra `createChatScrollRuntime` options.
 */
export async function loadChatUnderFakeTimers(options = {}) {
    const runtime = await createChatScrollRuntime({ chatTruncation: 4, ...options });
    const chatEl = document.getElementById('chat');
    const geom = installScrollGeometry(chatEl, { scrollHeight: 2400, clientHeight: 400, scrollTop: 0 });
    jest.useFakeTimers();

    for (let i = 0; i < 6; i++) {
        runtime.script.chat.push(makeChatMessage(i));
    }

    let loadedAt = null;
    const printing = runtime.script.printMessages().then(() => { loadedAt = Date.now(); });
    for (let step = 0; loadedAt === null && step < 200; step++) {
        await jest.advanceTimersByTimeAsync(1);
    }
    await printing;
    expect(loadedAt).not.toBeNull();

    const advanceToAfterLoad = (elapsed) => jest.advanceTimersByTimeAsync(loadedAt + elapsed - Date.now());
    return { runtime, chatEl, geom, loadedAt, advanceToAfterLoad };
}

/**
 * Records the fake-clock time of every `requestAnimationFrame` call from now on. A timer callback that asks for a
 * frame shows its own firing time this way, without the up-to-16 ms rounding of the frame that follows.
 * Call it after `jest.useFakeTimers()`, and restore mocks before calling `jest.useRealTimers()` so the spy does not
 * write a destroyed fake clock back onto `window.requestAnimationFrame`.
 * @returns {number[]} Request times, appended as frames are requested.
 */
export function recordAnimationFrameRequests() {
    const requestTimes = [];
    const requestFrame = window.requestAnimationFrame;
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
        requestTimes.push(Date.now());
        return requestFrame.call(window, callback);
    });
    return requestTimes;
}
