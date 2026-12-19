/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import { TextEncoder } from 'node:util';
import v8 from 'node:v8';

import * as realConstants from '../../../public/scripts/constants.js';
import { event_types } from '../../../public/scripts/events.js';
import { importWorldInfoModule } from '../../support/util/world-info-module-harness.js';

if (typeof globalThis.structuredClone !== 'function') {
    globalThis.structuredClone = value => v8.deserialize(v8.serialize(value));
}
if (typeof globalThis.TextEncoder === 'undefined') {
    globalThis.TextEncoder = TextEncoder;
}
if (typeof globalThis.CSS === 'undefined' || typeof globalThis.CSS.escape !== 'function') {
    globalThis.CSS = {
        ...(globalThis.CSS ?? {}),
        escape: value => String(value).replace(/([^\w-])/g, '\\$1'),
    };
}

const pub = relative => fileURLToPath(new URL(`../../../public/${relative}`, import.meta.url));

const realEscapeHtml = value => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 20) {
    for (let index = 0; index < turns; index++) {
        await Promise.resolve();
    }
}

beforeEach(() => {
    Object.defineProperty(globalThis.navigator, 'connection', { value: {}, configurable: true });
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    window.jQuery?.(document).off();
    delete globalThis.__sbBootPrefetch;
    delete globalThis.SillyBunnyShell;
    document.body.replaceChildren();
    document.head.replaceChildren();
});

// Run world-info.js tests last because importWorldInfoModule mocks public/scripts/extensions.js.
describe('world-info.js fixes', () => {
    beforeEach(async () => {
        await jest.unstable_mockModule(pub('scripts/constants.js'), () => ({ ...realConstants }));
        await jest.unstable_mockModule(pub('scripts/sillybunny-delete-confirm.js'), () => ({
            confirmVerb: (label, opts = {}) => ({ okButton: label, ...(opts.destructive ? { defaultResult: 0 } : {}) }),
        }));
    });

    test('importEmbeddedWorldInfoBatch ignores shallow cards without data and caps filename sanitization concurrency', async () => {
        const shallowCharacters = [
            { type: 'character', id: 0, item: { name: 'ShallowNoData' } },
            { type: 'character', id: 1, item: { name: 'NoBook', data: {} } },
        ];
        for (let i = 2; i < 17; i++) {
            shallowCharacters.push({
                type: 'character',
                id: i,
                item: {
                    name: `Char ${i}`,
                    data: { character_book: { name: `Book ${i}`, entries: [] } },
                },
            });
        }

        let inFlight = 0;
        let maxInFlight = 0;
        const sanitizeCalls = [];
        const { worldInfo, mocks } = await importWorldInfoModule();
        mocks.script.getEntitiesList.mockReturnValue(shallowCharacters);
        mocks.utils.getSanitizedFilename.mockImplementation(async (name) => {
            sanitizeCalls.push(name);
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise(resolve => setTimeout(resolve, 10));
            inFlight--;
            return name;
        });
        mocks.popup.callGenericPopup.mockResolvedValueOnce(0);
        worldInfo.setWorldInfoSettings({}, { world_names: [] });

        await worldInfo.importEmbeddedWorldInfoBatch();

        expect(sanitizeCalls).toHaveLength(15);
        expect(sanitizeCalls).not.toContain('ShallowNoData\'s Lorebook');
        expect(sanitizeCalls).not.toContain('NoBook\'s Lorebook');
        expect(maxInFlight).toBeGreaterThan(1);
        expect(maxInFlight).toBeLessThanOrEqual(5);
    });

    test('setWorldInfoSettings creates safe Option nodes and delete confirmation escapes malicious lorebook names', async () => {
        document.body.innerHTML = `
            <div id="WorldInfo">
                <select id="world_info" multiple></select>
                <select id="world_editor_select"><option value="">None</option></select>
                <select id="world_info_sort_order"><option value="0" data-field="uid" data-order="asc" selected>UID</option></select>
                <input id="world_info_search" value="" />
                <button id="world_popup_delete"></button>
                <div id="world_info_pagination"></div>
                <div id="world_popup_entries_list"></div>
            </div>
        `;
        const hostileName = '</option><img src=x onerror=alert(1)>';
        const { mocks, $ } = await importWorldInfoModule({
            books: { [hostileName]: { entries: {} } },
            skipWorldInfo: true,
        });
        mocks.utils.escapeHtml = realEscapeHtml;
        const worldInfo = await import('../../../public/scripts/world-info.js');

        worldInfo.setWorldInfoSettings({ world_info: { globalSelect: [hostileName] } }, { world_names: [hostileName] });

        expect(document.querySelector('img')).toBeNull();
        expect(document.querySelector('#world_info option').textContent).toBe(hostileName);
        expect(document.querySelector('#world_info option').selected).toBe(true);
        expect(document.querySelectorAll('#world_editor_select option')[1].textContent).toBe(hostileName);

        mocks.popup.Popup.show.confirm.mockResolvedValueOnce(0);
        await worldInfo.showWorldEditor(hostileName);
        $('#world_popup_delete').trigger('click');
        await flushMicrotasks(10);

        expect(mocks.popup.Popup.show.confirm).toHaveBeenCalledWith(
            expect.stringContaining('&lt;/option&gt;&lt;img src=x onerror=alert(1)&gt;'),
            'This action is irreversible!',
            expect.anything(),
        );
        expect(mocks.popup.Popup.show.confirm.mock.calls[0][0]).not.toContain('<img');
    });

    test('WorldInfoTimedEffects leaves live chat_metadata untouched on dry-run and Conversation scanTarget passes', async () => {
        const books = {
            'Aster Book': {
                entries: {
                    1: { uid: 1, key: ['moon'], sticky: 3, content: 'Sticky lore.', position: 0, order: 100 },
                },
            },
        };
        const { worldInfo, state } = await importWorldInfoModule({
            books,
            chat_metadata: { existingKey: 'keep' },
        });
        worldInfo.setWorldInfoSettings({}, { world_names: ['Aster Book'] });

        await worldInfo.checkWorldInfo(['Aster: moon'], 4000, true);
        expect(Object.hasOwn(state.chat_metadata, 'timedWorldInfo')).toBe(false);

        state.chat_metadata.timedWorldInfo = { sticky: { bad: null, existing: { hash: 1, start: 0, end: 10, protected: false } }, cooldown: {} };
        const beforeDryRun = structuredClone(state.chat_metadata.timedWorldInfo);
        await worldInfo.checkWorldInfo(['Aster: moon'], 4000, true);
        expect(state.chat_metadata.timedWorldInfo).toEqual(beforeDryRun);

        await worldInfo.checkWorldInfo(['User: moon'], 4000, false, undefined, { characterId: 0, chatWorld: '', personaWorld: '', userName: 'User' });
        expect(state.chat_metadata.timedWorldInfo).toEqual(beforeDryRun);
    });

    test('onWorldInfoChange guards invalid indices, CHAT_CHANGED skips wasted getSortedEntries, and checkWorldInfo skips tokenization when 0 entries match', async () => {
        document.body.innerHTML = `
            <select id="world_info" multiple></select>
            <button class="chat_lorebook_button"></button>
        `;
        const fetchMock = jest.fn(async (url, init) => {
            if (url === '/api/worldinfo/get') {
                const { name } = JSON.parse(init.body);
                return { ok: true, json: async () => ({ entries: { 0: { uid: 0, key: ['dragon'], content: 'Fire', position: 0, order: 100 } }, name }) };
            }
            return { ok: true, json: async () => ({ world_names: ['ValidBook'] }) };
        });

        const { worldInfo, mocks, $ } = await importWorldInfoModule({
            fetch: fetchMock,
            chat_metadata: { world_info: 'ValidBook' },
        });
        worldInfo.setWorldInfoSettings({ world_info: { globalSelect: ['ValidBook'] } }, { world_names: ['ValidBook'] });
        $('#world_info').append(new Option('StaleIndex', '99', false, true), new Option('Empty', '', false, true));

        expect(() => worldInfo.onWorldInfoChange('__notSlashCommand__')).not.toThrow();
        expect(worldInfo.selected_world_info).toEqual(['ValidBook']);
        expect(document.querySelector('#world_info option[value="99"]').selected).toBe(false);
        expect(mocks.toastr.error).toHaveBeenCalledWith(expect.stringContaining('99'));

        fetchMock.mockClear();
        mocks.eventSource.emit.mockClear();
        await mocks.eventSource.emit(event_types.CHAT_CHANGED);
        expect(document.querySelector('.chat_lorebook_button').classList.contains('world_set')).toBe(true);
        expect(fetchMock).not.toHaveBeenCalled();

        mocks.getTokenCountAsync.mockClear();
        const res = await worldInfo.checkWorldInfo(['Quiet message with no trigger'], 4000, true);
        expect(res.allActivatedEntries.size).toBe(0);
        expect(mocks.getTokenCountAsync).not.toHaveBeenCalled();
    });

    test('openWorldInfoEditor settles false immediately when loadWorldInfo fails instead of waiting 5s', async () => {
        jest.useFakeTimers();
        document.body.innerHTML = '<div id="WorldInfo"><select id="world_editor_select"><option value="">None</option></select><div id="world_popup_entries_list"></div></div>';
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        globalThis.SillyBunnyShell = { openTab: jest.fn(async () => true) };

        const controller = {
            ready: Promise.resolve(),
            renderRevision: 0,
            whenBookShown: jest.fn((_name, { isCurrent }) => new Promise(resolve => {
                const timer = setInterval(() => {
                    if (!isCurrent()) {
                        clearInterval(timer);
                        resolve(false);
                    }
                }, 50);
            })),
        };

        let loadMode = 'null';
        const fetchMock = jest.fn(async (url) => {
            if (url === '/api/worldinfo/get') {
                if (loadMode === 'throw') throw new Error('network down');
                return { ok: false, status: 500, json: async () => null };
            }
            return { ok: true, json: async () => ({ world_names: ['BrokenBook'] }) };
        });

        const { worldInfo } = await importWorldInfoModule({
            fetch: fetchMock,
            worldInfoEditorMock: { mountWorldInfoEditor: jest.fn(() => controller) },
        });
        worldInfo.setWorldInfoSettings({}, { world_names: ['BrokenBook'] });
        worldInfo.initWorldInfo();

        const firstOpen = worldInfo.openWorldInfoEditor('BrokenBook');
        await flushMicrotasks(25);
        await expect(firstOpen).resolves.toBe(false);

        loadMode = 'throw';
        const secondOpen = worldInfo.openWorldInfoEditor('BrokenBook');
        await flushMicrotasks(25);
        await expect(secondOpen).resolves.toBe(false);
        expect(errorSpy).toHaveBeenCalled();
    });

    test('pendingWorldInfoSaves flushes via keepalive on pagehide/beforeunload, settles failed saves cleanly, and handles concurrent lifecycle blocks', async () => {
        jest.useFakeTimers();
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        document.body.innerHTML = '<div id="WorldInfo"><select id="world_info" multiple></select><select id="world_editor_select"><option value="">None</option></select></div>';

        const editCalls = [];
        let failNextEdit = false;
        let holdDelete = null;
        const fetchMock = jest.fn(async (url, init = {}) => {
            if (url === '/api/worldinfo/get') {
                return { ok: true, json: async () => ({ entries: { 0: { uid: 0, content: 'Initial' } } }) };
            }
            if (url === '/api/worldinfo/edit') {
                editCalls.push({ init, body: JSON.parse(init.body) });
                if (failNextEdit) {
                    failNextEdit = false;
                    return { ok: false, status: 500, statusText: 'Err' };
                }
                return { ok: true, json: async () => ({ name: JSON.parse(init.body).name }) };
            }
            if (url === '/api/worldinfo/delete') {
                if (holdDelete) await holdDelete.promise;
                return { ok: true, json: async () => ({}) };
            }
            if (url === '/api/settings/get') {
                return { ok: true, json: async () => ({ world_names: ['Lore'] }) };
            }
            return { ok: true, json: async () => ({}) };
        });

        const { worldInfo, mocks } = await importWorldInfoModule({ fetch: fetchMock });
        worldInfo.setWorldInfoSettings({}, { world_names: ['Lore'] });

        const loaded = await worldInfo.loadWorldInfo('Lore');
        loaded.entries[0].content = 'Unsaved before reload';
        await worldInfo.saveWorldInfo('Lore', loaded, false);
        window.dispatchEvent(new Event('pagehide'));
        window.dispatchEvent(new Event('beforeunload'));
        await flushMicrotasks(10);

        expect(editCalls).toHaveLength(1);
        expect(editCalls[0].init.keepalive).toBe(true);
        expect(editCalls[0].body.data.entries[0].content).toBe('Unsaved before reload');

        editCalls.length = 0;
        const bigBook = await worldInfo.loadWorldInfo('Lore');
        bigBook.entries[0].content = 'x'.repeat(70 * 1024);
        await worldInfo.saveWorldInfo('Lore', bigBook, false);
        window.dispatchEvent(new Event('pagehide'));
        await flushMicrotasks(10);
        expect(editCalls).toHaveLength(1);
        expect(editCalls[0].init.keepalive).toBeUndefined();

        editCalls.length = 0;
        await worldInfo.saveWorldInfo('LoreA', { entries: { 0: { uid: 0, content: 'a'.repeat(40 * 1024) } } }, false);
        await worldInfo.saveWorldInfo('LoreB', { entries: { 0: { uid: 0, content: 'b'.repeat(40 * 1024) } } }, false);
        window.dispatchEvent(new Event('pagehide'));
        await flushMicrotasks(10);
        expect(editCalls).toHaveLength(2);
        expect(editCalls[0].init.keepalive).toBe(true);
        expect(editCalls[1].init.keepalive).toBeUndefined();

        const loaded2 = await worldInfo.loadWorldInfo('Lore');
        loaded2.entries[0].content = 'Fail flush';
        failNextEdit = true;
        await worldInfo.saveWorldInfo('Lore', loaded2, false);
        holdDelete = deferred();
        const delOne = worldInfo.deleteWorldInfo('Lore');
        await flushMicrotasks(15);
        const delTwo = await worldInfo.deleteWorldInfo('Lore');
        expect(delTwo).toBe(false);
        expect(mocks.toastr.warning).toHaveBeenCalledWith('Another operation is already in progress for this World Info');

        holdDelete.resolve();
        await expect(delOne).resolves.toBe(true);
        expect(errorSpy).toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalled();
    });

    test('reloadEditor drops stale blur deferrals after switching books and preserves active search on same-book reload', async () => {
        jest.useFakeTimers();
        document.body.innerHTML = `
            <div id="WorldInfo">
                <select id="world_info" multiple></select>
                <select id="world_editor_select"><option value="">None</option></select>
                <select id="world_info_sort_order"><option value="0" data-field="uid" data-order="asc" selected>UID</option></select>
                <input id="world_info_search" value="" />
                <input id="draft_field" value="abc" />
                <div id="world_info_pagination"></div>
                <div id="world_popup_entries_list"></div>
            </div>
        `;
        const books = {
            BookA: { entries: { 0: { uid: 0, comment: 'Dragon', content: 'Fire' } } },
            BookB: { entries: { 0: { uid: 0, comment: 'Castle', content: 'Stone' } } },
        };
        const { worldInfo, $ } = await importWorldInfoModule({ books });
        worldInfo.setWorldInfoSettings({}, { world_names: ['BookA', 'BookB'] });
        worldInfo.initWorldInfo();
        await worldInfo.setWorldInfoEditorAdapter({ render: jest.fn() });

        $('#world_editor_select').val('0').trigger('change');
        await flushMicrotasks(20);
        expect(worldInfo.getWorldInfoEditorState().name).toBe('BookA');

        $('#world_info_search').val('Dragon');
        worldInfo.worldInfoFilter.setFilterData('worldInfoSearch', 'Dragon', true);
        worldInfo.reloadEditor('BookA');
        await flushMicrotasks(20);
        expect($('#world_info_search').val()).toBe('Dragon');

        const draftInput = document.getElementById('draft_field');
        draftInput.focus();
        worldInfo.reloadEditor('BookA', true);
        $('#world_editor_select').val('1').trigger('change');
        await flushMicrotasks(20);
        expect(worldInfo.getWorldInfoEditorState().name).toBe('BookB');
        expect($('#world_info_search').val()).toBe('');

        draftInput.blur();
        jest.advanceTimersByTime(50);
        await flushMicrotasks(20);
        expect(worldInfo.getWorldInfoEditorState().name).toBe('BookB');
    });

    test('scroll listener uses passive: true and skips legacy autocomplete DOM queries when rebuilt editor adapter is active', async () => {
        document.body.innerHTML = `
            <div id="WorldInfo">
                <div id="world_popup_entries_list">
                    <div class="world_entry"><input name="group" /></div>
                </div>
            </div>
        `;
        const worldInfoEl = document.getElementById('WorldInfo');
        const listEl = document.getElementById('world_popup_entries_list');
        const wiAddSpy = jest.spyOn(worldInfoEl, 'addEventListener');
        const listAddSpy = jest.spyOn(listEl, 'addEventListener');

        const { worldInfo, $ } = await importWorldInfoModule();
        const autocompleteSpy = jest.fn(() => undefined);
        $.fn.autocomplete = autocompleteSpy;

        worldInfo.setWorldInfoSettings({}, { world_names: [] });
        worldInfo.initWorldInfo();

        expect(wiAddSpy).toHaveBeenCalledWith('scroll', expect.any(Function), { passive: true });
        expect(listAddSpy).toHaveBeenCalledWith('scroll', expect.any(Function), { passive: true });

        worldInfoEl.dispatchEvent(new Event('scroll'));
        expect(autocompleteSpy).toHaveBeenCalled();

        autocompleteSpy.mockClear();
        await worldInfo.setWorldInfoEditorAdapter({ render: jest.fn() });
        worldInfoEl.dispatchEvent(new Event('scroll'));
        listEl.dispatchEvent(new Event('scroll'));
        expect(autocompleteSpy).not.toHaveBeenCalled();
    });

    test('worldInfoCacheVersions bumps monotonic tokens and rejects stale delayed reads after many book updates', async () => {
        const delayedGet = deferred();
        const fetchMock = jest.fn(async (url, init = {}) => {
            if (url === '/api/worldinfo/get') {
                const { name } = JSON.parse(init.body);
                if (name === 'TargetBook') {
                    await delayedGet.promise;
                    return { ok: true, json: async () => ({ entries: { 0: { uid: 0, content: 'Stale' } } }) };
                }
                return { ok: true, json: async () => ({ entries: {} }) };
            }
            if (url === '/api/worldinfo/edit') {
                return { ok: true, json: async () => ({ name: JSON.parse(init.body).name }) };
            }
            if (url === '/api/worldinfo/delete') {
                return { ok: true, json: async () => ({}) };
            }
            if (url === '/api/settings/get') {
                return { ok: true, json: async () => ({ world_names: ['TargetBook'] }) };
            }
            return { ok: true, json: async () => ({}) };
        });

        const { worldInfo } = await importWorldInfoModule({ fetch: fetchMock });
        worldInfo.setWorldInfoSettings({}, { world_names: ['TargetBook'] });

        for (let i = 0; i < 520; i++) {
            await worldInfo.saveWorldInfo(`TransientBook_${i}`, { entries: {} }, true);
        }

        const staleLoad = worldInfo.loadWorldInfo('TargetBook');
        await flushMicrotasks(10);
        await worldInfo.deleteWorldInfo('TargetBook');
        delayedGet.resolve();

        await expect(staleLoad).resolves.toBeNull();
        expect(worldInfo.worldInfoCache.has('TargetBook')).toBe(false);
    });
});
