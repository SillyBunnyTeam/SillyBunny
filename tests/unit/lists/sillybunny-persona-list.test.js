/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom tests assert DOM synchronously. */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

import { importPersonasModule } from '../../support/util/personas-module-harness.js';

// The real personas.js, captured before it is mocked, answers the tests of a failed list request.
const { eventSource: sharedEventSource, event_types: sharedEventTypes } = await import('../../../public/scripts/events.js');
let realPersonasFetchImpl = async () => ({ ok: true, json: async () => [] });
const realPersonasBundle = await importPersonasModule({
    eventSource: sharedEventSource,
    event_types: sharedEventTypes,
    fetch: (...args) => realPersonasFetchImpl(...args),
});
await realPersonasBundle.personas.initPersonas();

jest.resetModules();

let adapter;
let records;
let avatarIds;
let states;
let popupChoice;
let actionMenu;
const power_user = { persona_sort_order: 'asc' };
const saveSettingsDebounced = jest.fn();
const thumbnail = jest.fn((_type, id) => `/thumbnail?file=${encodeURIComponent(id)}`);
await jest.unstable_mockModule('../../../public/script.js', () => ({ getThumbnailUrlForViewport: thumbnail, saveSettingsDebounced }));
await jest.unstable_mockModule('../../../public/scripts/browser-fixes.js', () => ({ isFirefox: () => false }));
await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({ power_user }));
const setAdapter = jest.fn(next => { adapter = next; });
const listAvatars = jest.fn(async () => [...avatarIds]);
const displayIds = jest.fn((ids, query) => ids.filter(id => !query || records[id]?.name.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => power_user.persona_sort_order === 'asc' ? records[a].name.localeCompare(records[b].name) : records[b].name.localeCompare(records[a].name)));
const defaultState = () => ({ inUse: false, default: false, locked: { chat: false, character: false } });
const usePersona = jest.fn(async id => {
    for (const state of Object.values(states)) state.inUse = false;
    (states[id] ??= defaultState()).inUse = true;
    await adapter.refresh('states');
});
const duplicate = jest.fn();
const remove = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({
    deletePersonaRecord: remove, duplicatePersonaRecord: duplicate, getPersonaDisplayAvatars: displayIds,
    getPersonaEditorStates: id => states[id] ?? defaultState(), getPersonaRecord: id => records[id] ?? null,
    listPersonaAvatars: listAvatars, setPersonaEditorAdapter: setAdapter, usePersona,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-persona-memory.js', () => ({ isPersonaMemoryOn: () => power_user.sb_persona_chat_memory !== false }));
const accountStorage = { getItem: jest.fn(() => '5'), setItem: jest.fn() };
await jest.unstable_mockModule('../../../public/scripts/util/AccountStorage.js', () => ({ accountStorage }));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const confirmDestructiveAction = jest.fn(async () => popupChoice === 1);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-delete-confirm.js', () => ({ confirmDestructiveAction }));
const animateListChange = jest.fn((_container, mutate) => mutate());
await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateListChange,
    play: jest.fn((_node, _frames, options) => { options?.onEnd?.(); return { cancel() {} }; }),
    stopMotion: jest.fn(), prefersReducedMotion: () => true, animateHeightFrom: jest.fn(),
    animateOut: jest.fn((_node, _frames, hide) => hide()),
    SPRING_NAVIGATION: {}, MOTION_FAST: 0, MOTION_SLOW: 0,
}));
const closeActionMenu = jest.fn(() => {
    const previous = actionMenu;
    actionMenu = null;
    previous?.trigger.setAttribute('aria-expanded', 'false');
    previous?.onClose?.();
});
const openActionMenu = jest.fn(options => {
    const toggling = actionMenu?.trigger === options.trigger;
    closeActionMenu();
    if (toggling) return;
    actionMenu = options;
    options.trigger.setAttribute('aria-expanded', 'true');
});
const isActionMenuOpen = jest.fn(trigger => Boolean(actionMenu) && (!trigger || actionMenu.trigger === trigger));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({ openActionMenu, closeActionMenu, isActionMenuOpen }));
const navigate = jest.fn(async () => ({ ok: true }));
let destination;
const register = jest.fn((_kind, value) => { destination = value; return () => { destination = null; }; });
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/object-navigation.js', () => ({ objectNavigation: { navigate, register } }));
const openPersonaSettings = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-persona-settings.js', () => ({ openPersonaSettings }));
await jest.unstable_mockModule('../../../public/scripts/user.js', () => ({ getCurrentUserHandle: () => 'test-user' }));
let picker;
const openPicker = jest.fn(options => { picker = options; return { close: jest.fn(), refresh: jest.fn() }; });
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/picker.js', () => ({ openPicker, closePicker: jest.fn(), isPickerOpen: () => false }));
const tags = [{ id: 'hero', name: 'Hero' }, { id: 'noir', name: 'Noir' }];
let favorites;
let personaTags;
const setPersonasFavorite = jest.fn(async (ids, favorite) => {
    for (const id of ids) favorites[favorite ? 'add' : 'delete'](id);
    await adapter.refresh('persona', ids[0]);
});
const setPersonasTag = jest.fn(async (ids, tagId, applied) => {
    for (const id of ids) personaTags[id] = [...(personaTags[id] ?? []).filter(own => own !== tagId), ...(applied ? [tagId] : [])];
    await adapter.refresh('persona', ids[0]);
});
const addPersonasTagByName = jest.fn(async () => {});
await jest.unstable_mockModule('../../../public/scripts/sillybunny-persona-labels.js', () => ({
    tagPickerItems: (offered = tags) => offered.map(tag => ({ value: tag.id, label: tag.name })),
    isPersonaFavorite: id => favorites.has(id), getPersonaTags: id => tags.filter(tag => personaTags[id]?.includes(tag.id)),
    renderPersonaTags: (slot, id) => slot.replaceChildren(...(personaTags[id] ?? []).map(tag => Object.assign(document.createElement('span'), { className: 'tag', textContent: tag }))),
    setPersonasFavorite, setPersonasTag, addPersonasTagByName,
}));

const { mountPersonaList } = await import('../../../public/scripts/sillybunny-persona-list.js');
const { personaDraftKey } = await import('../../../public/scripts/sillybunny-persona-views.js');
const { eventSource, event_types } = await import('../../../public/scripts/events.js');
const folderStore = await import('../../../public/scripts/sillybunny-folders.js');
let container;
let mounted;
let storage;

function subscribeLegacyPersonaChatStates() {
    realPersonasBundle.personas.setPersonaEditorAdapter(adapter);
    const forward = () => sharedEventSource.emit(sharedEventTypes.CHAT_CHANGED);
    eventSource.on(event_types.CHAT_CHANGED, forward);
    return () => {
        eventSource.removeListener(event_types.CHAT_CHANGED, forward);
        realPersonasBundle.personas.setPersonaEditorAdapter(null);
    };
}

function personas(count = 3) {
    avatarIds = Array.from({ length: count }, (_, index) => `avatar-${index}.png`);
    records = Object.fromEntries(avatarIds.map((id, index) => [id, {
        avatarId: id, name: `Persona ${String(index).padStart(2, '0')}`,
        descriptor: { title: index === 0 ? 'A title' : '', description: 'First line\nSecond line' },
    }]));
}

async function settle() {
    for (let index = 0; index < 30; index++) await Promise.resolve();
}

async function mount(count = 3) {
    personas(count);
    mounted = mountPersonaList(container);
    await mounted.ready;
    await settle();
}

async function menuAction(label, selector = '[data-action-id="more"]') {
    const trigger = container.querySelector(selector);
    if (!isActionMenuOpen(trigger)) trigger.click();
    await settle();
    const action = actionMenu.sections.flatMap(section => section.items).find(item => item.label === label);
    closeActionMenu();
    action.onSelect();
    await settle();
}

const headerButton = id => container.querySelector(`.sb-character-list__header [data-action-id="${id}"]`);
const rowIds = () => [...container.querySelectorAll('.sb-persona-row')].map(row => row.dataset.avatarId);

beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    adapter = null;
    states = {};
    popupChoice = 0;
    actionMenu = null;
    mounted = null;
    power_user.persona_sort_order = 'asc';
    power_user.personas = {};
    power_user.sb_folders = folderStore.normalizeFoldersData(null);
    let folderId = 0;
    folderStore.configureFolderStore({ powerUser: power_user, saveSettingsDebounced, idFactory: () => `folder-${++folderId}` });
    listAvatars.mockImplementation(async () => [...avatarIds]);
    duplicate.mockReset();
    remove.mockReset();
    favorites = new Set();
    personaTags = {};
    picker = null;
    storage = { Personas_PerPage: '5' };
    accountStorage.getItem.mockImplementation(key => storage[key] ?? null);
    accountStorage.setItem.mockImplementation((key, value) => { storage[key] = value; });
    setAdapter.mockImplementation(next => { adapter = next; });
    localStorage.clear();
    document.body.innerHTML = `<div id="sb-settings-page"><div id="sb_character_persona_panel"><div id="PersonaManagement">
        <div id="legacy"><button id="personas_backup"></button><button id="personas_restore"></button><button class="user_stats_button"></button></div>
        </div></div></div>`;
    container = document.getElementById('PersonaManagement');
    globalThis.matchMedia = jest.fn(() => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() }));
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    globalThis.SillyBunnyShell = { openTab: jest.fn() };
});

afterEach(() => {
    mounted?.destroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete globalThis.matchMedia;
    delete globalThis.ResizeObserver;
    delete globalThis.SillyBunnyShell;
    document.body.replaceChildren();
});

describe('Personas list', () => {
    function realAvatarList(fetch) {
        return async () => {
            realPersonasFetchImpl = fetch;
            return await realPersonasBundle.personas.listPersonaAvatars();
        };
    }

    test('real HTTP list failure rejects first readiness and reopening fetches successfully', async () => {
        personas();
        const fetch = jest.fn().mockResolvedValueOnce({ ok: false })
            .mockResolvedValue({ ok: true, json: async () => [...avatarIds] });
        listAvatars.mockImplementation(realAvatarList(fetch));
        mounted = mountPersonaList(container);
        await expect(mounted.ready).rejects.toThrow();
        expect(container.querySelector('.sb-persona-list')).toBeNull();
        mounted = mountPersonaList(container);
        await mounted.ready;
        expect(rowIds()).toEqual(avatarIds);
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    test('real refresh failure preserves rows and the next reveal retries the list', async () => {
        personas();
        const fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => [...avatarIds] });
        listAvatars.mockImplementation(realAvatarList(fetch));
        mounted = mountPersonaList(container);
        await mounted.ready;
        const row = container.querySelector('.sb-persona-row');
        fetch.mockResolvedValueOnce({ ok: false });
        await expect(adapter.refresh('list')).rejects.toThrow();
        expect(rowIds()).toEqual(avatarIds);
        expect(container.querySelector('.sb-persona-row')).toBe(row);
        await settle();
        expect(fetch).toHaveBeenCalledTimes(2);
        await mounted.prepareReveal();
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(rowIds()).toEqual(avatarIds);
    });

    test('malformed JSON lists reject the strict editor API while legacy avatar callers keep empty-success', async () => {
        const fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ invalid: true }) });
        await expect(realAvatarList(fetch)()).rejects.toThrow('Error');
        realPersonasFetchImpl = fetch;
        await expect(realPersonasBundle.personas.getUserAvatars(false)).resolves.toEqual([]);
    });

    test('invalid hosts fail fast', () => {
        expect(() => mountPersonaList(null)).toThrow('#PersonaManagement');
        expect(() => mountPersonaList(document.createElement('div'))).toThrow('#PersonaManagement');
    });

    test.each(['hidden', 'aria-hidden'])('adapter visibility respects ancestor %s', async attribute => {
        await mount();
        const panel = document.getElementById('sb_character_persona_panel');
        panel.setAttribute(attribute, attribute === 'aria-hidden' ? 'true' : '');
        expect(adapter.isOpen()).toBe(false);
        panel.removeAttribute(attribute);
        expect(adapter.isOpen()).toBe(true);
    });

    test('an inert ancestor does not close the open editor, because a phone keeps the pane that is off screen inert', async () => {
        await mount();
        const panel = document.getElementById('sb_character_persona_panel');
        panel.setAttribute('inert', '');
        expect(adapter.isOpen()).toBe(true);
        panel.removeAttribute('inert');
    });

    test('search debounces 300ms and distinguishes no results from an empty library', async () => {
        await mount();
        displayIds.mockClear();
        const input = container.querySelector('.sb-persona-search');
        input.value = 'missing';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        jest.advanceTimersByTime(299);
        expect(displayIds).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        await settle();
        expect(displayIds).toHaveBeenCalledWith(avatarIds, 'missing');
        expect(rowIds()).toEqual([]);
        expect(container.querySelector('.sb-character-list__status').textContent).toBe('No Results FoundTry a different search');
        expect(container.querySelector('.sb-character-list__box').hidden).toBe(true);
        expect(container.querySelector('.sb-character-list__search-status').textContent).toBe('No results');
    });

    test('sort menu has a titled radio section and persists asc/desc', async () => {
        await mount();
        container.querySelector('[data-action-id="sort"]').click();
        await settle();
        expect(actionMenu.sections.map(section => section.title)).toEqual(['Sort']);
        expect(actionMenu.sections[0].items.map(({ checked }) => checked)).toEqual([true, false, false]);
        await menuAction('Z-A', '[data-action-id="sort"]');
        expect(power_user.persona_sort_order).toBe('desc');
        expect(saveSettingsDebounced).toHaveBeenCalled();
        expect(rowIds()).toEqual([...avatarIds].reverse());
    });

    test('Rows Shown… in the list menu sets the size of a batch and starts again from the first one', async () => {
        accountStorage.setItem.mockImplementation((key, value) => { if (key === 'Personas_PerPage') accountStorage.getItem.mockReturnValue(value); });
        await mount(60);
        await menuAction('Rows Shown…', '[data-action-id="more"]');
        expect(actionMenu.sections.map(({ title, items }) => [title, items.map(({ label, checked }) => [label, checked])]))
            .toEqual([['Rows Shown', [['25', true], ['50', false], ['100', false], ['250', false]]]]);
        actionMenu.sections[0].items[1].onSelect();
        await settle();
        expect(accountStorage.setItem).toHaveBeenCalledWith('Personas_PerPage', '50');
        expect(rowIds()).toHaveLength(50);
    });

    test('an avatar notification cannot mask a simultaneous record deletion', async () => {
        await mount();
        const id = avatarIds[0];
        delete records[id];
        await Promise.all([adapter.refresh('avatar', id), adapter.refresh('persona', id)]);
        expect(rowIds()).not.toContain(id);
    });

    test('a list refresh reloads overwritten avatar images without replacing their rows', async () => {
        await mount();
        const row = container.querySelector('.sb-persona-row');
        thumbnail.mockClear();
        await adapter.refresh('list');
        expect(container.querySelector('.sb-persona-row')).toBe(row);
        expect(thumbnail).toHaveBeenCalledWith('persona', avatarIds[0], true);
    });

    test('legacy Backup, Restore and Usage Stats remain hidden transports', async () => {
        await mount();
        for (const [label, selector] of [['Backup', '#personas_backup'], ['Restore', '#personas_restore'], ['Usage Stats', '.user_stats_button']]) {
            const handler = jest.fn();
            document.querySelector(selector).addEventListener('click', handler);
            await menuAction(label);
            expect(handler).toHaveBeenCalledTimes(1);
        }
    });

    test('mount is idempotent, and SillyTavern\'s panel stays in the page behind the list', async () => {
        await mount();
        expect(mountPersonaList(container)).toBe(mounted);
        expect(container.querySelectorAll('.sb-persona-list')).toHaveLength(1);
        expect(container.querySelector('#legacy')).not.toBeNull();
        expect(container.classList.contains('sb-persona-list-mounted')).toBe(true);
        expect(setAdapter).toHaveBeenCalledTimes(1);
        expect(container.querySelector('.sb-persona-list').getAttribute('aria-label')).toBe('Personas');
    });

    test('a list that could not be read releases the adapter, and mounting again works', async () => {
        personas();
        const failure = new Error('Avatar list unavailable');
        listAvatars.mockRejectedValueOnce(failure);
        const first = mountPersonaList(container);
        await expect(first.ready).rejects.toBe(failure);
        expect(adapter).toBeNull();
        expect(destination).toBeNull();
        mounted = mountPersonaList(container);
        expect(mounted).not.toBe(first);
        await mounted.ready;
        expect(rowIds()).toEqual(avatarIds);
    });

    test('rows have a lazy avatar, a subtitle, labelled badges, a pencil and a menu', async () => {
        await mount();
        states[avatarIds[0]] = { inUse: true, default: true, locked: { chat: true, character: true } };
        await adapter.refresh('states');
        const row = container.querySelector('.sb-persona-row');
        expect(row.parentNode.matches('.ds-entity-list__rows[role="list"]')).toBe(true);
        expect(row.matches('.ds-entity-row.ds-entity-row--activatable')).toBe(true);
        expect(row.dataset.sbListKey).toBe(`persona:${avatarIds[0]}`);
        expect(row.getAttribute('role')).toBe('listitem');
        expect(row.tabIndex).toBe(0);
        const avatar = row.querySelector('img');
        expect([avatar.getAttribute('loading'), avatar.getAttribute('decoding'), avatar.alt]).toEqual(['lazy', 'async', '']);
        expect(thumbnail).toHaveBeenCalledWith('persona', avatarIds[0], false);
        expect(row.querySelector('.ds-entity-row__title').textContent).toBe(records[avatarIds[0]].name);
        expect([...container.querySelectorAll('.ds-entity-row__subtitle')].slice(0, 2).map(node => node.textContent)).toEqual(['A title', 'First line']);
        expect([...row.querySelectorAll('.sb-persona-row-badges i')].map(badge => [badge.getAttribute('aria-label'), badge.title])).toEqual([
            ['Default Persona', 'Default Persona'],
            ['Persona Is Locked to the Current Chat', 'Persona Is Locked to the Current Chat'],
            ['Persona Is Locked to the Current Character', 'Persona Is Locked to the Current Character'],
        ]);
        expect([...row.querySelectorAll('.ds-entity-row__suffix button')].map(node => node.getAttribute('aria-label'))).toEqual(['Edit', 'Actions for Persona 00']);
    });

    test('a click uses the persona, marks its row as the current one and leaves the page open', async () => {
        await mount();
        const rows = [...container.querySelectorAll('.sb-persona-row')];
        rows[0].click();
        await settle();
        rows[1].click();
        await settle();
        expect(usePersona.mock.calls).toEqual([[avatarIds[0]], [avatarIds[1]]]);
        expect(rows.map(row => [row.getAttribute('aria-current'), row.classList.contains('is-active-entity'), row.classList.contains('is-selected')]))
            .toEqual([[null, false, false], ['true', true, true], [null, false, false]]);
        expect(rows[1].querySelector('.sb-character-list__active-dot')).not.toBeNull();
        expect(navigate).not.toHaveBeenCalled();
        expect(container.querySelector('.sb-persona-list').hidden).toBe(false);
    });

    test.each(['Enter', ' '])('arrow keys move between the rows, and %j uses the persona, but not from a button of its row', async key => {
        await mount();
        const press = (target, pressed) => target.dispatchEvent(new KeyboardEvent('keydown', { key: pressed, bubbles: true, cancelable: true }));
        const rows = [...container.querySelectorAll('.sb-persona-row')];
        rows[0].focus();
        press(rows[0], 'ArrowDown');
        expect(document.activeElement).toBe(rows[1]);
        press(rows[1], 'End');
        expect(document.activeElement).toBe(rows[2]);
        press(rows[2], 'Home');
        expect(document.activeElement).toBe(rows[0]);
        press(rows[0].querySelector('.ds-entity-row__suffix button'), key);
        await settle();
        expect(usePersona).not.toHaveBeenCalled();
        press(rows[0], key);
        await settle();
        expect(usePersona).toHaveBeenCalledWith(avatarIds[0]);
    });

    test('the pencil and New open the editor, and Back knows the list as the origin', async () => {
        await mount();
        container.querySelectorAll('.sb-persona-row')[1].querySelector('[aria-label="Edit"]').click();
        await settle();
        headerButton('new').click();
        await settle();
        expect(navigate.mock.calls.map(([target]) => target)).toEqual([{ kind: 'persona-editor', id: avatarIds[1] }, { kind: 'persona-create' }]);
        expect(navigate.mock.calls.map(([, { from }]) => from())).toEqual([{ kind: 'persona-list' }, { kind: 'persona-list' }]);
        expect(usePersona).not.toHaveBeenCalled();
    });

    test('the row menu offers Select, Use This Persona, Favorites, Duplicate and Delete', async () => {
        await mount();
        const rowMenu = '.sb-persona-row .ds-entity-row__suffix [aria-haspopup="menu"]';
        container.querySelector(rowMenu).click();
        await settle();
        const items = () => actionMenu.sections.flatMap(section => section.items);
        expect(items().map(({ label }) => label)).toEqual(['Select', 'Use This Persona', 'Favorites', 'Duplicate', 'Delete']);
        expect(items().at(-1).danger).toBe(true);
        await menuAction('Use This Persona', rowMenu);
        expect(usePersona).toHaveBeenCalledWith(avatarIds[0]);
        container.querySelector(rowMenu).click();
        await settle();
        expect(items().find(item => item.label === 'Use This Persona').disabled).toBe(true);
        await menuAction('Delete', rowMenu);
        expect(remove).toHaveBeenCalledWith(avatarIds[0]);
    });

    test('Duplicate shows the copy in the list and focuses its row', async () => {
        await mount();
        duplicate.mockImplementation(async () => {
            records['copy.png'] = { avatarId: 'copy.png', name: 'Persona 00 (copy)', descriptor: {} };
            avatarIds.push('copy.png');
            await eventSource.emit(event_types.PERSONA_CREATED, { avatarId: 'copy.png' });
            return 'copy.png';
        });
        await menuAction('Duplicate', '.sb-persona-row .ds-entity-row__suffix [aria-haspopup="menu"]');
        expect(rowIds()).toContain('copy.png');
        expect(document.activeElement).toBe(container.querySelector('[data-avatar-id="copy.png"]'));
    });

    test.each(['[data-action-id="sort"]', '[data-action-id="more"]', '.sb-persona-row [aria-haspopup="menu"]'])('a second click on %s closes its menu', async selector => {
        await mount();
        const trigger = container.querySelector(selector);
        trigger.click();
        await settle();
        expect(isActionMenuOpen(trigger)).toBe(true);
        trigger.click();
        await settle();
        expect(isActionMenuOpen()).toBe(false);
    });

    test('Persona Settings opens from the list menu', async () => {
        await mount();
        await menuAction('Persona Settings');
        await settle();
        expect(openPersonaSettings).toHaveBeenCalledTimes(1);
    });

    test.each([['1 persona', 1], ['3 personas', 3], ['0 personas', 0]])('the header reads "%s"', async (text, count) => {
        await mount(count);
        expect(container.querySelector('.sb-list-header__subtitle').textContent).toBe(text);
    });

    test('an empty library offers New', async () => {
        await mount(0);
        expect(container.querySelector('.sb-character-list__status .sb-status-page__title').textContent).toBe('No Personas');
        container.querySelector('.sb-character-list__status button').click();
        await settle();
        expect(navigate).toHaveBeenCalledWith({ kind: 'persona-create' }, expect.anything());
    });

    test('a change of a persona redraws its row in place', async () => {
        await mount();
        const row = container.querySelector('.sb-persona-row');
        const avatar = row.querySelector('img');
        records[avatarIds[0]].name = 'Another name';
        records[avatarIds[0]].descriptor.title = 'Another title';
        await adapter.refresh('persona', avatarIds[0]);
        expect(container.querySelector('[data-avatar-id="avatar-0.png"]')).toBe(row);
        expect(row.querySelector('img')).toBe(avatar);
        expect(row.querySelector('[aria-haspopup="menu"]').getAttribute('aria-label')).toBe('Actions for Another name');
        expect(row.querySelector('.ds-entity-row__title').textContent).toBe('Another name');
        expect(row.querySelector('.ds-entity-row__subtitle').textContent).toBe('Another title');
        expect(row.getAttribute('aria-label')).toBe('Another name');
    });

    test('a change behind a hidden page draws nothing until the page is shown again', async () => {
        await mount();
        document.getElementById('sb_character_persona_panel').hidden = true;
        const before = container.innerHTML;
        records[avatarIds[0]].name = 'Changed while hidden';
        listAvatars.mockClear();
        await Promise.all([adapter.refresh('persona', avatarIds[0]), adapter.refresh('states')]);
        folderStore.createFolder('personas', 'Made while hidden');
        await settle();
        expect(container.innerHTML).toBe(before);
        await mounted.prepareReveal();
        expect(listAvatars).not.toHaveBeenCalled();
        expect(container.querySelector('.sb-folder-row .ds-entity-row__title').textContent).toBe('Made while hidden');
        expect(container.querySelector('.sb-persona-row .ds-entity-row__title').textContent).toBe('Changed while hidden');
    });

    test('a change that comes in while the page is prepared is drawn before it is shown', async () => {
        await mount();
        document.getElementById('sb_character_persona_panel').hidden = true;
        let finish;
        listAvatars.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await adapter.refresh('list');
        const preparing = mounted.prepareReveal();
        records[avatarIds[0]].name = 'Late change';
        await adapter.refresh('persona', avatarIds[0]);
        finish([...avatarIds]);
        await preparing;
        expect(container.querySelector('[data-avatar-id="avatar-0.png"] .ds-entity-row__title').textContent).toBe('Late change');
    });

    test('events of personas refresh the list, and a deleted persona loses its draft', async () => {
        await mount();
        avatarIds.push('made.png');
        records['made.png'] = { avatarId: 'made.png', name: 'Made', descriptor: {} };
        await eventSource.emit(event_types.PERSONA_CREATED, { avatarId: 'made.png' });
        expect(rowIds()).toContain('made.png');
        localStorage.setItem(personaDraftKey('made.png'), 'draft');
        delete records['made.png'];
        await eventSource.emit(event_types.PERSONA_DELETED, { avatarId: 'made.png' });
        expect(localStorage.getItem(personaDraftKey('made.png'))).toBeNull();
        expect(rowIds()).toEqual(['avatar-0.png', 'avatar-1.png', 'avatar-2.png']);
    });

    test('a change of chat, which personas.js forwards, updates the badges', async () => {
        await mount();
        const unsubscribe = subscribeLegacyPersonaChatStates();
        try {
            states[avatarIds[0]] = { inUse: false, default: false, locked: { chat: true, character: false } };
            await eventSource.emit(event_types.CHAT_CHANGED, 'chat');
            await settle();
            expect(container.querySelector('.sb-persona-row-badges i').title).toBe('Persona Is Locked to the Current Chat');
        } finally { unsubscribe(); }
    });

    test('a change of the list moves its rows, but not while a search is typed', async () => {
        await mount();
        animateListChange.mockClear();
        await menuAction('Z-A', '[data-action-id="sort"]');
        expect(animateListChange).toHaveBeenCalledTimes(1);
        const input = container.querySelector('.sb-persona-search');
        input.value = 'persona 01';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        jest.advanceTimersByTime(300);
        await settle();
        expect(rowIds()).toEqual(['avatar-1.png']);
        expect(animateListChange).toHaveBeenCalledTimes(1);
    });

    describe('Back to the list', () => {
        test('brings back the search, the batches, the scroll position and the focus', async () => {
            await mount(60);
            container.querySelector('.sb-list-show-more__button').click();
            await settle();
            const row = container.querySelector('[data-avatar-id="avatar-40.png"]');
            row.querySelector('[aria-label="Edit"]').focus();
            const box = container.querySelector('.sb-character-list__box');
            box.scrollTop = 120;
            const state = destination.captureState();
            expect(state).toEqual({ query: '', batches: 2, scrollTop: 120, focusKey: 'persona:avatar-40.png' });

            const panel = document.getElementById('sb_character_persona_panel');
            panel.hidden = true;
            box.scrollTop = 0;
            document.activeElement.blur();
            globalThis.SillyBunnyShell.openTab.mockImplementation(async () => {
                await mounted.prepareReveal();
                panel.hidden = false;
                mounted.onReveal();
                return mounted;
            });
            await expect(destination.open({ kind: 'persona-list' }, { restore: state, isCurrent: () => true })).resolves.toBe(true);
            expect(globalThis.SillyBunnyShell.openTab).toHaveBeenCalledWith('characters', 'persona');
            expect(rowIds()).toHaveLength(50);
            expect(box.scrollTop).toBe(120);
            expect(document.activeElement).toBe(row);
        });

        test('any other way to the page shows the persona in use, in a later batch too', async () => {
            await mount(60);
            power_user.personas = Object.fromEntries(avatarIds.map(id => [id, records[id].name]));
            states['avatar-45.png'] = { ...defaultState(), inUse: true };
            document.getElementById('sb_character_persona_panel').hidden = true;
            await mounted.prepareReveal();
            expect(container.querySelector('[aria-current="true"]').dataset.avatarId).toBe('avatar-45.png');
        });
    });

    describe('reveal()', () => {
        test('loads the batch of the persona, never shrinks the list, and focuses the row', async () => {
            await mount(60);
            expect(await mounted.reveal('avatar-45.png')).toBe(true);
            expect(rowIds()).toHaveLength(50);
            expect(document.activeElement.dataset.avatarId).toBe('avatar-45.png');
            expect(await mounted.reveal('avatar-12.png')).toBe(true);
            expect(rowIds()).toHaveLength(50);
            expect(await mounted.reveal('gone.png')).toBe(false);
        });

        test('opens the folder and clears a search that leaves the persona out', async () => {
            const cast = folderStore.createFolder('personas', 'Cast', { expanded: false });
            folderStore.setFolder('personas', ['avatar-1.png'], cast.id);
            await mount(3);
            const input = container.querySelector('.sb-persona-search');
            input.value = 'persona 02';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            jest.advanceTimersByTime(300);
            await settle();
            expect(await mounted.reveal('avatar-1.png')).toBe(true);
            expect(input.value).toBe('');
            expect(folderStore.getFolders('personas')[0].expanded).toBe(true);
            expect(document.activeElement.dataset.avatarId).toBe('avatar-1.png');
        });
    });

    describe('Show More', () => {
        const showMore = () => container.querySelector('.sb-list-show-more');
        const press = async () => {
            container.querySelector('.sb-list-show-more__button').click();
            await settle();
        };

        test('loads the list in batches of the saved size, and has no pager', async () => {
            await mount(35);
            expect(container.querySelector('.sb-list-pagination')).toBeNull();
            expect(rowIds()).toHaveLength(25);
            expect(showMore().parentElement.matches('.ds-entity-list__footer')).toBe(true);
            expect(showMore().hidden).toBe(false);
            await press();
            expect(rowIds()).toHaveLength(35);
            expect(showMore().hidden).toBe(true);
            expect(container.querySelector('.ds-entity-list__footer').hidden).toBe(true);
        });

        test('keeps focus in the list when the press loads the last batch', async () => {
            await mount(28);
            const button = container.querySelector('.sb-list-show-more__button');
            button.focus();
            await press();
            expect(rowIds()).toHaveLength(28);
            expect(document.activeElement).toBe(container.querySelectorAll('.sb-persona-row')[25]);
        });

        test.each([['10', 25], ['not a number', 50], ['0', 50], [null, 50]])('a saved size of %p makes batches of %i', async (saved, size) => {
            accountStorage.getItem.mockReturnValue(saved);
            await mount(60);
            expect(rowIds()).toHaveLength(size);
        });

        test('a search starts again from the first batch, and a sort does too', async () => {
            await mount(60);
            await press();
            expect(rowIds()).toHaveLength(50);
            const input = container.querySelector('.sb-persona-search');
            input.value = 'persona';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            jest.advanceTimersByTime(300);
            await settle();
            expect(rowIds()).toHaveLength(25);
            await press();
            expect(rowIds()).toHaveLength(50);
            await menuAction('Z-A', '[data-action-id="sort"]');
            expect(rowIds()).toHaveLength(25);
        });

    });

    describe('sort in the header', () => {
        test('the sort button precedes the header menu and the header keeps its other buttons', async () => {
            await mount();
            const field = container.querySelector('.sb-list-search-bar');
            const sort = container.querySelector('[data-action-id="sort"]');
            expect(field.contains(sort)).toBe(false);
            expect(container.querySelector('.sb-character-list__header').contains(sort)).toBe(true);
            expect([...container.querySelectorAll('.sb-character-list__header button')].map(node => node.getAttribute('aria-label')))
                .toEqual(['Search', 'New', 'Grid View', 'View Options', 'More…']);
        });

        test('the sort button shows a non-default order, and the Search toggle shows only whether the search field is shown', async () => {
            await mount();
            const sort = container.querySelector('[data-action-id="sort"]');
            const search = headerButton('search');
            expect([sort.getAttribute('aria-pressed'), search.getAttribute('aria-pressed')]).toEqual(['false', 'false']);
            await menuAction('Z-A', '[data-action-id="sort"]');
            expect([sort.getAttribute('aria-pressed'), search.getAttribute('aria-pressed')]).toEqual(['true', 'false']);
            search.click();
            await settle();
            expect([sort.getAttribute('aria-pressed'), search.getAttribute('aria-pressed')]).toEqual(['true', 'true']);
            await menuAction('A-Z', '[data-action-id="sort"]');
            expect([sort.getAttribute('aria-pressed'), search.getAttribute('aria-pressed')]).toEqual(['false', 'true']);
            search.click();
            await settle();
            expect(search.getAttribute('aria-pressed')).toBe('false');
        });

        test('pressing the sort button keeps an empty search open only until the click', async () => {
            await mount();
            const search = headerButton('search');
            search.click();
            await settle();
            const input = container.querySelector('.sb-persona-search');
            expect(container.querySelector('.sb-list-search-bar').hidden).toBe(false);
            input.focus();
            expect(document.activeElement).toBe(input);
            container.querySelector('[data-action-id="sort"]').dispatchEvent(new Event('pointerdown', { bubbles: true }));
            input.dispatchEvent(new FocusEvent('focusout', { relatedTarget: null, bubbles: true }));
            expect(container.querySelector('.sb-list-search-bar').hidden).toBe(false);
            container.querySelector('[data-action-id="sort"]').click();
            await settle();
            expect(container.querySelector('.sb-list-search-bar').hidden).toBe(true);
        });
    });

    describe('selection mode', () => {
        const check = index => container.querySelectorAll('.sb-persona-row .sb-selection-check')[index];
        const bar = id => container.querySelector(`.sb-character-list__selection-bar [data-action-id="${id}"]`);

        async function select(...indexes) {
            await menuAction('Select');
            for (const index of indexes) check(index).click();
            await settle();
        }

        test('the list menu starts it, and it replaces the header and takes the row buttons out of use', async () => {
            await mount();
            await select(0, 1);
            const editor = container.querySelector('.sb-persona-list');
            expect(editor.dataset.selectionMode).toBe('true');
            expect(container.querySelector('.sb-character-list__selection-header .sb-selection-header')).not.toBeNull();
            expect([...container.querySelectorAll('.sb-character-list__selection-bar [data-action-id]')].map(node => node.dataset.actionId))
                .toEqual(['favorite', 'tag', 'folder', 'duplicate', 'delete']);
            expect([...container.querySelectorAll('.sb-persona-row .ds-entity-row__suffix')].every(node => node.inert)).toBe(true);
            container.querySelector('.sb-selection-cancel').click();
            await settle();
            expect(editor.dataset.selectionMode).toBe('false');
            expect([...container.querySelectorAll('.sb-persona-row .ds-entity-row__suffix')].some(node => node.inert)).toBe(false);
        });

        test('a click on a row selects it and does not use the persona', async () => {
            await mount();
            await select(0);
            container.querySelector('[data-avatar-id="avatar-1.png"]').click();
            await settle();
            expect(usePersona).not.toHaveBeenCalled();
            expect(container.querySelector('[data-avatar-id="avatar-1.png"]').classList.contains('is-selection-selected')).toBe(true);
        });

        test('Move to Folder files the selection and leaves selection mode', async () => {
            await mount();
            const folder = folderStore.createFolder('personas', 'Cast');
            await select(0, 2);
            bar('folder').click();
            await settle();
            const items = actionMenu.sections.flatMap(section => section.items);
            expect(items.map(item => item.label)).toEqual(['No Folder', 'Cast']);
            items[1].onSelect();
            await settle();
            expect(folderStore.getFolderId('personas', 'avatar-0.png')).toBe(folder.id);
            expect(folderStore.getFolderId('personas', 'avatar-2.png')).toBe(folder.id);
            expect(folderStore.getFolderId('personas', 'avatar-1.png')).toBeNull();
            expect(container.querySelector('.sb-persona-list').dataset.selectionMode).toBe('false');
        });

        test('Duplicate copies each selected persona once', async () => {
            await mount();
            await select(0, 1);
            bar('duplicate').click();
            await settle();
            expect(duplicate.mock.calls.map(([id]) => id)).toEqual(['avatar-0.png', 'avatar-1.png']);
        });

        test('Delete asks once for the set, then deletes each persona silently', async () => {
            await mount();
            popupChoice = 1;
            states['avatar-1.png'] = { ...defaultState(), default: true };
            await select(0, 1);
            globalThis.toastr = { warning: jest.fn(), error: jest.fn() };
            try {
                remove.mockImplementation(async () => true);
                bar('delete').click();
                await settle();
                expect(confirmDestructiveAction).toHaveBeenCalledTimes(1);
                expect(confirmDestructiveAction).toHaveBeenCalledWith({ text: 'Delete 2 personas? This cannot be undone.', confirmLabel: 'Delete' });
                expect(remove.mock.calls).toEqual([['avatar-0.png', { silent: true }], ['avatar-1.png', { silent: true }]]);
                expect(globalThis.toastr.warning).toHaveBeenCalledTimes(1);
                expect(globalThis.toastr.warning).toHaveBeenCalledWith('The default persona was deleted. You will need to set a new default persona.', 'Default persona deleted');
            } finally {
                delete globalThis.toastr;
            }
        });

        test('declining the confirmation deletes nothing and keeps the selection', async () => {
            await mount();
            popupChoice = 0;
            await select(0);
            bar('delete').click();
            await settle();
            expect(remove).not.toHaveBeenCalled();
            expect(container.querySelector('.sb-persona-list').dataset.selectionMode).toBe('true');
        });
    });

    describe('folders', () => {
        const headers = () => [...container.querySelectorAll('.sb-folder-row')];
        // A folder header has no aria-label: its name is its title, then its count, as the content reads.
        const headerNames = () => headers().map(header => {
            expect(header.hasAttribute('aria-label')).toBe(false);
            return [...header.querySelectorAll('.ds-entity-row__title, .ds-entity-row__subtitle')].map(node => node.textContent).join(' ');
        });
        const order = () => [...container.querySelectorAll('.sb-persona-list__rows > *')]
            .map(row => row.classList.contains('sb-folder-row') ? `folder:${row.dataset.folderId}` : row.dataset.avatarId);

        test('lists a folder header with its members, then the unfiled personas, and counts them with the persona strings', async () => {
            const folder = folderStore.createFolder('personas', 'Cast');
            folderStore.setFolder('personas', ['avatar-2.png', 'avatar-1.png'], folder.id);
            await mount(4);
            expect(order()).toEqual([`folder:${folder.id}`, 'avatar-1.png', 'avatar-2.png', 'avatar-0.png', 'avatar-3.png']);
            expect(headerNames()).toEqual(['Cast 2 personas']);
            expect(headers()[0].getAttribute('aria-expanded')).toBe('true');
            const classes = [...container.querySelectorAll('.sb-persona-list__rows > *')].map(row => [
                row.classList.contains('is-folder-section-start'), row.classList.contains('is-folder-member'), row.classList.contains('is-folder-section-end'),
            ]);
            expect(classes).toEqual([[true, false, false], [false, true, false], [false, true, true], [false, false, false], [false, false, false]]);
            expect(container.querySelector('.sb-list-header__subtitle').textContent).toBe('4 personas');
        });

        test('counts one persona with the singular string and shows an empty folder', async () => {
            const one = folderStore.createFolder('personas', 'One');
            folderStore.createFolder('personas', 'Empty');
            folderStore.setFolder('personas', ['avatar-0.png'], one.id);
            await mount(2);
            expect(headerNames()).toEqual(['One 1 persona', 'Empty 0 personas']);
        });

        test('a header toggles its folder from a click and from Enter, and the choice is stored', async () => {
            const folder = folderStore.createFolder('personas', 'Cast');
            folderStore.setFolder('personas', ['avatar-1.png'], folder.id);
            await mount(3);
            headers()[0].click();
            await settle();
            expect(folderStore.getFolders('personas')[0].expanded).toBe(false);
            expect(order()).toEqual([`folder:${folder.id}`, 'avatar-0.png', 'avatar-2.png']);
            expect(headers()[0].getAttribute('aria-expanded')).toBe('false');
            headers()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            await settle();
            expect(folderStore.getFolders('personas')[0].expanded).toBe(true);
            expect(order()).toContain('avatar-1.png');
            expect(usePersona).not.toHaveBeenCalled();
        });

        test('a search opens the folders that hold a match, hides the others and leaves the stored state alone', async () => {
            const cast = folderStore.createFolder('personas', 'Cast', { expanded: false });
            const other = folderStore.createFolder('personas', 'Other');
            folderStore.setFolder('personas', ['avatar-1.png'], cast.id);
            folderStore.setFolder('personas', ['avatar-2.png'], other.id);
            await mount(3);
            expect(order()).not.toContain('avatar-1.png');
            const input = container.querySelector('.sb-persona-search');
            input.value = 'persona 01';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            jest.advanceTimersByTime(300);
            await settle();
            expect(order()).toEqual([`folder:${cast.id}`, 'avatar-1.png']);
            expect(headers()[0].classList.contains('is-folder-temporarily-expanded')).toBe(true);
            expect(folderStore.getFolders('personas').map(folder => folder.expanded)).toEqual([false, true]);
            headers()[0].click();
            await settle();
            expect(folderStore.getFolders('personas')[0].expanded).toBe(false);
            input.value = '';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            jest.advanceTimersByTime(300);
            await settle();
            expect(order()).toEqual([`folder:${cast.id}`, `folder:${other.id}`, 'avatar-2.png', 'avatar-0.png']);
        });

        test('a folder change from the Folder Manager or the editor redraws the list, and one of another scope does not', async () => {
            await mount(3);
            const folder = folderStore.createFolder('personas', 'Cast');
            folderStore.setFolder('personas', ['avatar-1.png'], folder.id);
            await settle();
            expect(order()).toEqual([`folder:${folder.id}`, 'avatar-1.png', 'avatar-0.png', 'avatar-2.png']);
            folderStore.deleteFolder('personas', folder.id);
            await settle();
            expect(headers()).toHaveLength(0);
            expect(rowIds()).toEqual(['avatar-0.png', 'avatar-1.png', 'avatar-2.png']);
            displayIds.mockClear();
            folderStore.createFolder('characters', 'Elsewhere');
            await settle();
            expect(displayIds).not.toHaveBeenCalled();
        });

        test('Manage Folders sits in the list menu and opens the Persona scope', async () => {
            const open = jest.fn();
            globalThis.SillyBunnyFolderManager = { open };
            try {
                await mount();
                container.querySelector('[data-action-id="more"]').click();
                await settle();
                expect(actionMenu.sections.flatMap(section => section.items).map(item => item.label)).toEqual([
                    'Select', 'Manage Tags', 'Clear All Filters', 'Rows Shown…', 'Manage Folders', 'Backup', 'Restore', 'Usage Stats', 'Persona Settings',
                ]);
                await menuAction('Manage Folders');
                expect(open).toHaveBeenCalledWith('personas');
            } finally {
                delete globalThis.SillyBunnyFolderManager;
            }
        });
    });

    describe('grid view', () => {
        const view = () => headerButton('view');

        test('the split button switches the view, which is saved under SillyTavern\'s key and read again', async () => {
            await mount();
            const list = container.querySelector('.sb-persona-list');
            expect([list.dataset.grid, view().title]).toEqual(['false', 'Grid View']);
            view().click();
            expect([list.dataset.grid, view().title, view().getAttribute('aria-label')]).toEqual(['true', 'List View', 'List View']);
            expect(storage.Personas_GridView).toBe('true');
            mounted.destroy();
            await mount();
            expect(container.querySelector('.sb-persona-list').dataset.grid).toBe('true');
            view().click();
            expect(storage.Personas_GridView).toBe('false');
        });

        test('a header without room for the split button offers the views and the order in the list menu', async () => {
            await mount();
            headerButton('more').click();
            await settle();
            expect(actionMenu.sections[0].items[0].label).toBe('Select');
            closeActionMenu();
            headerButton('sort').parentElement.hidden = true;
            await menuAction('View Options');
            expect(actionMenu.sections.map(({ title, items }) => [title, items.map(item => item.label)])).toEqual([
                ['View', ['List', 'Grid']], ['Sort', ['A-Z', 'Z-A', 'Favorites']],
            ]);
            actionMenu.sections[0].items[1].onSelect();
            await settle();
            expect(container.querySelector('.sb-persona-list').dataset.grid).toBe('true');
        });
    });

    describe('favorites', () => {
        test('the row menu marks a persona, whose row then has a star', async () => {
            await mount();
            const rowMenu = '.sb-persona-row [aria-haspopup="menu"]';
            await menuAction('Favorites', rowMenu);
            expect(setPersonasFavorite).toHaveBeenLastCalledWith([avatarIds[0]], true);
            expect(container.querySelector('.sb-persona-row .sb-persona-row-badges i').title).toBe('Favorites');
            await menuAction('Favorites', rowMenu);
            expect(setPersonasFavorite).toHaveBeenLastCalledWith([avatarIds[0]], false);
            expect(container.querySelector('.sb-persona-row .sb-persona-row-badges i')).toBeNull();
        });

        test('the third order puts them first and leaves SillyTavern\'s order on a value that it knows', async () => {
            favorites.add('avatar-2.png');
            await mount();
            await menuAction('Favorites', '[data-action-id="sort"]');
            expect(rowIds()).toEqual(['avatar-2.png', 'avatar-0.png', 'avatar-1.png']);
            expect(power_user.persona_sort_order).toBe('asc');
            expect(headerButton('sort').getAttribute('aria-pressed')).toBe('true');
            await menuAction('A-Z', '[data-action-id="sort"]');
            expect(rowIds()).toEqual(['avatar-0.png', 'avatar-1.png', 'avatar-2.png']);
            expect(headerButton('sort').getAttribute('aria-pressed')).toBe('false');
        });

        test('selection mode marks all of the selected ones, and unmarks them once all are marked', async () => {
            favorites.add('avatar-0.png');
            await mount();
            for (const expected of [true, false]) {
                await menuAction('Select');
                container.querySelectorAll('.sb-persona-row').forEach((row, index) => { if (index < 2) row.click(); });
                container.querySelector('.sb-character-list__selection-bar [data-action-id="favorite"]').click();
                await settle();
                expect(setPersonasFavorite).toHaveBeenLastCalledWith(['avatar-0.png', 'avatar-1.png'], expected);
            }
        });
    });

    describe('tags and filters', () => {
        const star = () => container.querySelector('.sb-character-list__filters .is-favorites');
        const tagButton = () => container.querySelector('.sb-character-list__filters button:not(.is-favorites)');

        beforeEach(() => {
            personaTags = { 'avatar-0.png': ['hero'], 'avatar-1.png': ['hero', 'noir'] };
            favorites.add('avatar-1.png');
        });

        test('a row shows the tags of its persona and follows a change of them', async () => {
            await mount();
            const chips = () => [...container.querySelectorAll('.sb-persona-row')].map(row => [...row.querySelectorAll('.tag')].map(tag => tag.textContent));
            expect(chips()).toEqual([['hero'], ['hero', 'noir'], []]);
            await setPersonasTag(['avatar-2.png'], 'noir', true);
            expect(chips()[2]).toEqual(['noir']);
        });

        test('a press on the star shows only favorites, the next leaves them out, the third ends the filter', async () => {
            await mount();
            const shown = [];
            for (let press = 0; press < 3; press++) {
                star().click();
                shown.push([rowIds(), star().getAttribute('aria-pressed'), star().classList.contains('is-active'), star().classList.contains('is-excluded')]);
            }
            expect(shown).toEqual([
                [['avatar-1.png'], 'true', true, false],
                [['avatar-0.png', 'avatar-2.png'], 'true', false, true],
                [['avatar-0.png', 'avatar-1.png', 'avatar-2.png'], 'false', false, false],
            ]);
        });

        test('the tag menu offers the tags in use, and several narrow the list together', async () => {
            personaTags['avatar-1.png'] = ['hero'];
            await mount();
            tagButton().click();
            expect(picker.items.map(item => item.label)).toEqual(['Hero']);
            await setPersonasTag(['avatar-1.png'], 'noir', true);
            tagButton().click();
            expect(picker.items.map(item => item.label)).toEqual(['Hero', 'Noir']);
            picker.onSelect('hero');
            expect(rowIds()).toEqual(['avatar-0.png', 'avatar-1.png']);
            picker.onSelect('noir');
            expect(rowIds()).toEqual(['avatar-1.png']);
            expect(tagButton().querySelector('.sb-tag-filter-menu-count').textContent).toBe('2');
            picker.onSelect('noir');
            expect([picker.getItemState('hero'), picker.getItemState('noir')]).toEqual(['selected', 'excluded']);
            expect(rowIds()).toEqual(['avatar-0.png']);
        });

        test('filters open a closed folder for its matches and hide a folder without any', async () => {
            const cast = folderStore.createFolder('personas', 'Cast', { expanded: false });
            folderStore.createFolder('personas', 'Empty');
            folderStore.setFolder('personas', ['avatar-1.png'], cast.id);
            await mount();
            expect(rowIds()).toEqual(['avatar-0.png', 'avatar-2.png']);
            star().click();
            expect(rowIds()).toEqual(['avatar-1.png']);
            expect([...container.querySelectorAll('.sb-folder-row .ds-entity-row__title')].map(title => title.textContent)).toEqual(['Cast']);
            expect(folderStore.getFolders('personas')[0].expanded).toBe(false);
        });

        test('a list without matches offers to clear the filters, and so does the list menu', async () => {
            favorites.clear();
            await mount();
            star().click();
            expect(container.querySelector('.sb-status-page__title').textContent).toBe('No Results Found');
            [...container.querySelectorAll('.sb-character-list__status button')].at(-1).click();
            expect(rowIds()).toHaveLength(3);
            star().click();
            await menuAction('Clear All Filters');
            expect(rowIds()).toHaveLength(3);
        });

        test('reveal() clears filters that leave the persona out', async () => {
            await mount();
            star().click();
            expect(await mounted.reveal('avatar-2.png')).toBe(true);
            expect(rowIds()).toHaveLength(3);
        });

        test('a tag that no persona has any more is no longer a filter, and without tags the menu is gone', async () => {
            await mount();
            tagButton().click();
            picker.onSelect('noir');
            expect(rowIds()).toEqual(['avatar-1.png']);
            personaTags = {};
            await adapter.refresh('persona');
            expect(rowIds()).toHaveLength(3);
            expect(tagButton().hidden).toBe(true);
        });

        test('selection mode ticks the tags that all have, and a pick gives a tag to all or takes it from all', async () => {
            await mount();
            await menuAction('Select');
            container.querySelectorAll('.sb-persona-row').forEach((row, index) => { if (index < 2) row.click(); });
            container.querySelector('.sb-character-list__selection-bar [data-action-id="tag"]').click();
            await settle();
            expect(picker.items.map(({ value }) => [value, picker.getItemState(value)])).toEqual([['hero', 'selected'], ['noir', null]]);
            picker.onSelect('noir');
            await settle();
            expect(setPersonasTag).toHaveBeenLastCalledWith(['avatar-0.png', 'avatar-1.png'], 'noir', true);
            picker.onSelect('hero');
            await settle();
            expect(setPersonasTag).toHaveBeenLastCalledWith(['avatar-0.png', 'avatar-1.png'], 'hero', false);
            picker.create.onCreate('Villain');
            await settle();
            expect(addPersonasTagByName).toHaveBeenCalledWith(['avatar-0.png', 'avatar-1.png'], 'Villain');
            expect(container.querySelector('.sb-persona-list').dataset.selectionMode).toBe('true');
        });
    });

    test('destroy unregisters the list and allows another mount', async () => {
        await mount();
        mounted.destroy();
        mounted.destroy();
        expect(setAdapter).toHaveBeenLastCalledWith(null);
        expect(destination).toBeNull();
        expect(container.querySelector('.sb-persona-list')).toBeNull();
        expect(container.classList.contains('sb-persona-list-mounted')).toBe(false);
        listAvatars.mockClear();
        await eventSource.emit(event_types.SETTINGS_UPDATED);
        expect(listAvatars).not.toHaveBeenCalled();
        const next = mountPersonaList(container);
        expect(next).not.toBe(mounted);
        mounted = next;
        await next.ready;
    });
});
