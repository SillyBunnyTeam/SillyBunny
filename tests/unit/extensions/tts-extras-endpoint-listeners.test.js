/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

const originalMatchMedia = window.matchMedia;
const originalRequestAnimationFrame = window.requestAnimationFrame;
const originalMutationObserver = globalThis.MutationObserver;
const originalDollar = globalThis.$;

afterEach(() => {
    jest.restoreAllMocks();
    window.matchMedia = originalMatchMedia;
    window.requestAnimationFrame = originalRequestAnimationFrame;
    globalThis.MutationObserver = originalMutationObserver;
    if (originalDollar === undefined) {
        delete globalThis.$;
    } else {
        globalThis.$ = originalDollar;
    }
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    document.documentElement.removeAttribute('style');
    document.body.className = '';
});

describe('TTS Extras endpoint listeners (Silero & XTTS)', () => {
    async function loadProvider(file, exportName, initialModules = []) {
        jest.resetModules();
        const listeners = new Map();
        const eventSource = {
            on: jest.fn((event, fn) => {
                if (!listeners.has(event)) listeners.set(event, []);
                listeners.get(event).push(fn);
            }),
            removeListener: jest.fn((event, fn) => {
                const list = listeners.get(event);
                if (!list) return;
                const idx = list.indexOf(fn);
                if (idx >= 0) list.splice(idx, 1);
            }),
            emit(event, ...args) {
                for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
            },
        };
        const activeModules = [...initialModules];
        await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({
            doExtrasFetch: jest.fn(async () => ({ ok: true, status: 200, json: async () => [], text: async () => '' })),
            getApiUrl: () => 'http://127.0.0.1:5100',
            modules: activeModules,
        }));
        await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
            eventSource,
            event_types: { EXTRAS_CONNECTED: 'extras_connected' },
        }));
        await jest.unstable_mockModule('../../../public/scripts/extensions/tts/index.js', () => ({
            saveTtsProviderSettings: jest.fn(),
        }));

        const values = new Map();
        globalThis.$ = jest.fn(selector => ({
            val(next) {
                if (arguments.length === 0) return values.get(selector) ?? '';
                values.set(selector, next);
                return this;
            },
            prop: jest.fn(() => this),
            text: jest.fn(() => this),
            on: jest.fn(() => this),
            is: jest.fn(() => false),
        }));

        const mod = await import(`../../../public/scripts/extensions/tts/${file}`);
        return { Provider: mod[exportName], eventSource, listeners, values };
    }

    test.each([
        ['silerotts.js', 'SileroTtsProvider', '#silero_tts_endpoint', 'silero-tts'],
        ['xtts.js', 'XTTSTtsProvider', '#xtts_tts_endpoint', 'xtts-tts'],
    ])('%s listens for EXTRAS_CONNECTED without setInterval and cleans up repeated loadSettings listeners', async (file, exportName, inputSelector, moduleName) => {
        const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
        const { Provider, eventSource, listeners, values } = await loadProvider(file, exportName, []);
        const provider = new Provider();

        await provider.loadSettings({});
        expect(setIntervalSpy).not.toHaveBeenCalled();
        expect(listeners.get('extras_connected')).toHaveLength(1);

        await provider.loadSettings({});
        expect(listeners.get('extras_connected')).toHaveLength(1);

        eventSource.emit('extras_connected', ['caption']);
        expect(listeners.get('extras_connected')).toHaveLength(1);
        expect(values.get(inputSelector)).not.toBe('http://127.0.0.1:5100/api/tts');

        eventSource.emit('extras_connected', [moduleName]);
        expect(provider.settings.provider_endpoint).toBe('http://127.0.0.1:5100/api/tts');
        expect(values.get(inputSelector)).toBe('http://127.0.0.1:5100/api/tts');
        expect(listeners.get('extras_connected')).toHaveLength(0);
    });

    test.each([
        ['silerotts.js', 'SileroTtsProvider'],
        ['xtts.js', 'XTTSTtsProvider'],
    ])('%s detaches EXTRAS_CONNECTED on dispose(), replacement instances, and failed checkReady()', async (file, exportName) => {
        const { Provider, listeners } = await loadProvider(file, exportName, []);

        const first = new Provider();
        await first.loadSettings({});
        expect(listeners.get('extras_connected')).toHaveLength(1);

        const second = new Provider();
        await second.loadSettings({});
        expect(listeners.get('extras_connected')).toHaveLength(1);

        const failing = new Provider();
        failing.checkReady = jest.fn(async () => {
            throw new Error('offline');
        });
        await expect(failing.loadSettings({})).rejects.toThrow('offline');
        expect(listeners.get('extras_connected')).toHaveLength(1);

        second.dispose();
        expect(listeners.get('extras_connected')).toHaveLength(0);
    });

    test.each([
        ['silerotts.js', 'SileroTtsProvider', '#silero_tts_endpoint'],
        ['xtts.js', 'XTTSTtsProvider', '#xtts_tts_endpoint'],
    ])('%s applies the Extras endpoint immediately when tts module is already connected', async (file, exportName, inputSelector) => {
        const { Provider, listeners, values } = await loadProvider(file, exportName, ['tts']);
        const provider = new Provider();

        await provider.loadSettings({});
        expect(provider.settings.provider_endpoint).toBe('http://127.0.0.1:5100/api/tts');
        expect(values.get(inputSelector)).toBe('http://127.0.0.1:5100/api/tts');
        expect(listeners.get('extras_connected') ?? []).toHaveLength(0);
    });
});
