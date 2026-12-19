/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom unit regressions. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';

import { importConnectionManagerModule } from '../../support/util/connection-manager-harness.js';
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const flushMicrotasks = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) {
        await Promise.resolve();
    }
};

const OriginalResizeObserver = globalThis.ResizeObserver;
const OriginalIntersectionObserver = globalThis.IntersectionObserver;
const OriginalMutationObserver = globalThis.MutationObserver;
const OriginalMatchMedia = window.matchMedia;
const OriginalRAF = window.requestAnimationFrame;
const OriginalCancelRAF = window.cancelAnimationFrame;

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    document.body.replaceChildren();
    document.head.replaceChildren();
    document.body.className = '';
    globalThis.ResizeObserver = OriginalResizeObserver;
    globalThis.IntersectionObserver = OriginalIntersectionObserver;
    globalThis.MutationObserver = OriginalMutationObserver;
    window.matchMedia = OriginalMatchMedia;
    window.requestAnimationFrame = OriginalRAF;
    window.cancelAnimationFrame = OriginalCancelRAF;
    delete window.toastr;
    delete globalThis.toastr;
});

describe('connection-manager/index.js: profile races, fallback signal, and escapeHtml', () => {
    const makeProfile = (id, name, model = 'gpt-4o') => ({
        id,
        name,
        mode: 'cc',
        api: 'openai',
        model,
        exclude: [],
    });

    test('/profile <None> awaits keepValuesOnScriptedLeave and CONNECTION_PROFILE_LOADED before resolving for chained commands', async () => {
        let releaseKeep;
        const keepGate = new Promise(resolve => { releaseKeep = resolve; });
        const timeline = [];

        const { addedCommands, eventSource, event_types, state } = await importConnectionManagerModule({
            extension_settings: {
                disabledExtensions: [],
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [makeProfile('p1', 'Alpha'), makeProfile('p2', 'Beta', 'gpt-5')],
                    folders: [],
                    favorites: [],
                },
            },
            notice: {
                takeProfileSwitchStart: jest.fn(() => ({ origin: 'scripted', notify: false, previousProfileId: state.extension_settings.connectionManager.selectedProfile })),
            },
            keptValues: {
                keepValuesOnScriptedLeave: jest.fn(async (prev, target) => {
                    timeline.push(`keep-start:${prev}->${target}`);
                    if (target === '') {
                        await keepGate;
                    }
                    timeline.push(`keep-end:${prev}->${target}`);
                }),
            },
        });
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, name => timeline.push(`loaded:${name}`));

        let noneResolved = false;
        const nonePromise = addedCommands.get('profile').callback({ await: 'true' }, '<None>').then(res => {
            noneResolved = true;
            timeline.push(`returned:${res}`);
            return res;
        });

        await flushMicrotasks();
        expect(noneResolved).toBe(false);

        releaseKeep();
        await expect(nonePromise).resolves.toBe('<None>');
        expect(state.extension_settings.connectionManager.selectedProfile).toBe('');
        expect(timeline).toEqual([
            'keep-start:p1->',
            'keep-end:p1->',
            'loaded:<None>',
            'returned:<None>',
        ]);

        await expect(addedCommands.get('profile').callback({ await: 'true', timeout: '0' }, 'Beta')).resolves.toBe('Beta');
        expect(state.extension_settings.connectionManager.selectedProfile).toBe('p2');
    });

    test('superseded reloadButton skips saveSettings, CONNECTION_PROFILE_LOADED, and Reload/Undo toasts', async () => {
        let releaseReloadModel;
        let modelCall = 0;
        const { eventSource, event_types, mocks } = await importConnectionManagerModule({
            extension_settings: {
                disabledExtensions: [],
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [makeProfile('p1', 'Alpha', 'm1'), makeProfile('p2', 'Beta', 'm2')],
                    folders: [],
                    favorites: [],
                },
            },
            commands: {
                model: async (_args, value) => {
                    modelCall++;
                    if (modelCall === 1) {
                        await new Promise(resolve => { releaseReloadModel = resolve; });
                    }
                    return value;
                },
            },
        });
        const loaded = [];
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, name => loaded.push(name));
        mocks.script.saveSettings.mockClear();

        document.getElementById('reload_connection_profile').click();
        await settle();

        const select = document.getElementById('connection_profiles');
        select.value = 'p2';
        select.dispatchEvent(new Event('change'));
        await settle();

        releaseReloadModel();
        await settle();

        expect(loaded).toEqual(['Beta']);
        expect(mocks.keptNotices.offerProfileReloadUndo).not.toHaveBeenCalled();
        expect(mocks.toastr.success).not.toHaveBeenCalledWith('Connection profile reloaded', '', expect.anything());
        expect(mocks.script.saveSettings).toHaveBeenCalledTimes(1);

        loaded.length = 0;
        let releaseSaveSettings;
        mocks.script.saveSettings.mockImplementationOnce(() => new Promise(resolve => { releaseSaveSettings = resolve; }));
        select.value = 'p1';
        select.dispatchEvent(new Event('change'));
        await settle();

        select.value = '';
        select.dispatchEvent(new Event('change'));
        await settle();

        releaseSaveSettings();
        await settle();
        expect(loaded).toEqual(['<None>']);
    });

    test('deleteButton and deleteAllButton emit LOADED(NONE) only when confirmed and the active profile was cleared', async () => {
        const { eventSource, event_types, mocks, state } = await importConnectionManagerModule({
            extension_settings: {
                disabledExtensions: [],
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [makeProfile('p1', 'Alpha'), makeProfile('p2', 'Beta')],
                    folders: [],
                    favorites: [],
                },
            },
        });
        const loaded = [];
        eventSource.on(event_types.CONNECTION_PROFILE_LOADED, name => loaded.push(name));

        mocks.Popup.show.confirm.mockResolvedValueOnce(0);
        document.getElementById('delete_connection_profile').click();
        await settle();
        expect(loaded).toEqual([]);
        expect(state.extension_settings.connectionManager.profiles).toHaveLength(2);

        mocks.Popup.mockImplementationOnce(function (content) {
            this.show = jest.fn(async () => {
                content.find('input[value="p2"]').prop('checked', true);
                return 1;
            });
        });
        mocks.Popup.show.confirm.mockResolvedValueOnce(1);
        document.getElementById('delete_all_connection_profiles').click();
        await settle();
        expect(state.extension_settings.connectionManager.profiles.map(p => p.id)).toEqual(['p1']);
        expect(state.extension_settings.connectionManager.selectedProfile).toBe('p1');
        expect(loaded).toEqual([]);

        mocks.Popup.show.confirm.mockResolvedValueOnce(1);
        document.getElementById('delete_connection_profile').click();
        await settle();
        expect(state.extension_settings.connectionManager.selectedProfile).toBeNull();
        expect(loaded).toEqual(['<None>']);
    });

    test('/profile-genstream fallback forwards abort signal and onStop handler, and deletion markup uses shared escapeHtml', async () => {
        const displayShows = [];
        const displayMarkStopped = jest.fn();
        const sendCalls = [];
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

        class SpyStreamingDisplay {
            show(opts) { displayShows.push(opts); }
            hide() {}
            updateReasoning() {}
            updateContent() {}
            complete() {}
            markStopped(opts) { displayMarkStopped(opts); }
        }

        const sendRequest = jest.fn((_id, _msgs, _max, opts) => {
            sendCalls.push(opts);
            if (opts.stream) {
                return Promise.reject(new Error('stream unsupported'));
            }
            return Promise.resolve({ content: 'Fallback answer', reasoning: '' });
        });

        const { addedCommands, mocks, popupCalls } = await importConnectionManagerModule({
            extension_settings: {
                disabledExtensions: [],
                connectionManager: {
                    selectedProfile: 'p1',
                    profiles: [makeProfile('p1', 'O\'Brien & "Friends" <1>')],
                    folders: [],
                    favorites: [],
                },
            },
            StreamingDisplay: SpyStreamingDisplay,
            shared: {
                ConnectionManagerRequestService: {
                    sendRequest,
                    getProfileIcon: jest.fn(() => 'fa-server'),
                },
                getProfileServiceTier: jest.fn(() => ''),
            },
        });

        document.getElementById('delete_all_connection_profiles').click();
        await settle();
        expect(popupCalls.length).toBeGreaterThan(0);
        const spanText = popupCalls.at(-1).content.find('span').text();
        expect(spanText).toBe('O\'Brien & "Friends" <1>');
        expect(mocks.utils).toHaveProperty('escapeHtml');

        const result = await addedCommands.get('profile-genstream').callback({ stop: 'true' }, 'Hello');
        expect(result).toBe('Fallback answer');
        expect(warnSpy).toHaveBeenCalled();
        expect(sendCalls).toHaveLength(2);
        expect(sendCalls[0].stream).toBe(true);
        expect(sendCalls[0].signal).toBeInstanceOf(AbortSignal);
        expect(sendCalls[1].stream).toBe(false);
        expect(sendCalls[1].signal).toBe(sendCalls[0].signal);
        expect(displayShows).toHaveLength(2);
        expect(typeof displayShows[0].onStop).toBe('function');
        expect(displayShows[1].onStop).toBe(displayShows[0].onStop);

        sendRequest.mockImplementationOnce(() => Promise.reject(new Error('stream unsupported')));
        sendRequest.mockImplementationOnce((_id, _msgs, _max, opts) => new Promise((_resolve, reject) => {
            opts.signal.addEventListener('abort', () => reject(new Error('Aborted')));
            void displayShows.at(-1).onStop();
        }));
        const stoppedResult = await addedCommands.get('profile-genstream').callback({ stop: 'true' }, 'Hello again');
        expect(stoppedResult).toBe('');
        expect(displayMarkStopped).toHaveBeenCalledTimes(1);
        expect(mocks.toastr.error).not.toHaveBeenCalled();
    });
});
