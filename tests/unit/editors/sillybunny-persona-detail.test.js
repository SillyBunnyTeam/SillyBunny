/** @jest-environment jsdom */
/* global globalThis */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { createToastrRecorder } from '../../support/util/toastr-recorder.js';

const translate = jest.fn((text, key) => key || text);
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
    translate,
}));
await jest.unstable_mockModule('../../../public/script.js', () => ({
    characters: [{ name: 'Alice', avatar: 'alice.png', creatorNotes: 'Navigator' }], default_avatar: '/default.png', default_user_avatar: '/user.png',
    name1: 'User',
    getCharacterRowData: character => character,
    getGroupRowData: group => ({ ...group, memberNamesText: 'Alice, Bob' }),
    getThumbnailUrl: (type, id) => `/thumbnail/${type}/${id}`,
    getMobileThumbnailUrl: (type, id) => `/small/${type}/${id}`,
    getThumbnailUrlForViewport: (type, id) => `/thumbnail/${type}/${id}`,
}));
await jest.unstable_mockModule('../../../public/scripts/group-chats.js', () => ({
    groups: [{ id: 'group-1', name: 'Test group' }],
    getGroupAvatar: () => [Object.assign(document.createElement('img'), { src: '/group.png', alt: '' })],
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-character-list-state.js', () => ({
    buildGroupMemberIndex: characters => ({ findMember: token => characters.find(character => character.avatar === token || character.name === token), findByAvatar: avatar => characters.find(character => character.avatar === avatar) }),
    resolveGroupRowData: group => ({ memberNamesText: group.members?.join(', ') ?? '' }),
}));
await jest.unstable_mockModule('../../../public/scripts/user.js', () => ({ getCurrentUserHandle: () => 'test-user' }));
const countTokens = jest.fn(async () => 12);
await jest.unstable_mockModule('../../../public/scripts/tokenizers.js', () => ({ getTokenCountAsync: countTokens }));
const openWorldInfoEditor = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/world-info.js', () => ({ world_names: ['Book A', 'Book B'], openWorldInfoEditor }));
const openActionMenu = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    openActionMenu, closeActionMenu: jest.fn(), isActionMenuOpen: () => false,
}));
const pickerClose = jest.fn();
const openPicker = jest.fn(() => ({ close: pickerClose }));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/picker.js', () => ({ openPicker, closePicker: jest.fn(), isPickerOpen: () => false }));
const popupShow = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({
    POPUP_TYPE: { CONFIRM: 'confirm' },
    POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0 },
    Popup: jest.fn().mockImplementation(function () {
        this.okButton = document.createElement('button');
        this.show = popupShow;
    }),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateHeightFrom: jest.fn(), animateIn: jest.fn(), animateOut: (_node, _frames, finish) => finish(), play: jest.fn((_node, _frames, options) => options?.onEnd?.()), stopMotion: jest.fn(),
    prefersReducedMotion: () => true, MOTION_EASE_OUT_QUAD: 'linear', MOTION_EASE_OUT_CUBIC: 'linear', MOTION_FAST: 0,
    MOTION_SLOW: 0, MOTION_POPOVER_CLOSE: 0, SPRING_DIALOG: {}, SPRING_NAVIGATION: {}, SPRING_SHEET: {},
}));

let state;
let activeId;
let defaultId;
let chatLock;
let currentConnection;
let appendixScope;
let deps;
const getPersonaRecord = jest.fn(id => state.personas[id] === undefined ? null : ({ avatarId: id, name: state.personas[id], descriptor: state.persona_descriptions[id] }));
const getPersonaActiveAppendixIds = jest.fn(id => [...(state.persona_descriptions[id]?.activeAppendices?.['alice.png'] ?? [])]);
const usePersona = jest.fn(async id => { activeId = id; });
const setPersonaDefault = jest.fn(async (id, enabled) => { defaultId = enabled ? id : ''; });
const setPersonaChatLock = jest.fn(async (id, enabled) => { chatLock = enabled ? id : ''; });
const setPersonaCharacterConnection = jest.fn(async (id, enabled) => {
    state.persona_descriptions[id].connections = enabled ? [{ ...currentConnection }] : [];
});
const removePersonaConnection = jest.fn(async (id, connection) => {
    state.persona_descriptions[id].connections = state.persona_descriptions[id].connections.filter(item => item.id !== connection.id);
});
const setPersonaLorebook = jest.fn(async (id, name) => { state.persona_descriptions[id].lorebook = name; });
const setPersonaAppendicesActive = jest.fn(async (id, ids) => { state.persona_descriptions[id].activeAppendices['alice.png'] = ids; });
const createPersonaRecord = jest.fn(async ({ name, title, description }) => {
    const id = 'new.png';
    state.personas[id] = name.trim();
    state.persona_descriptions[id] = descriptor({ title, description });
    return id;
});
const duplicatePersonaRecord = jest.fn(async () => 'duplicate.png');
const deletePersonaRecord = jest.fn(async id => {
    delete state.personas[id];
    delete state.persona_descriptions[id];
    return true;
});
const changePersonaImage = jest.fn();
const convertPersonaToCharacter = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/personas.js', () => ({
    getPersonaRecord, getPersonaActiveAppendixIds, getPersonaModelDeps: () => deps,
    getPersonaEditorStates: id => ({ inUse: activeId === id, default: defaultId === id, locked: {
        chat: chatLock === id,
        character: Boolean(currentConnection && state.persona_descriptions[id]?.connections?.some(connection => connection.id === currentConnection.id)),
    } }),
    getPersonaAppendixScope: () => appendixScope,
    getCurrentConnectionObj: () => currentConnection,
    usePersona, setPersonaDefault, setPersonaChatLock, setPersonaCharacterConnection, removePersonaConnection,
    setPersonaLorebook, setPersonaAppendicesActive, createPersonaRecord, duplicatePersonaRecord,
    deletePersonaRecord, changePersonaImage, convertPersonaToCharacter, setPersonaEditorAdapter: jest.fn(),
}));
const allTags = [{ id: 'hero', name: 'Hero' }, { id: 'noir', name: 'Noir' }];
let ownTags;
const setPersonasTag = jest.fn(async ([avatarId], tagId, applied) => { ownTags[avatarId] = [...(ownTags[avatarId] ?? []).filter(id => id !== tagId), ...(applied ? [tagId] : [])]; });
const addPersonasTagByName = jest.fn((avatarIds, name) => {
    if (!allTags.some(tag => tag.name === name)) allTags.push({ id: name.toLowerCase(), name });
    return setPersonasTag(avatarIds, allTags.find(tag => tag.name === name).id, true);
});
await jest.unstable_mockModule('../../../public/scripts/sillybunny-persona-labels.js', () => ({
    setPersonasTag, addPersonasTagByName, getPersonaTags: id => allTags.filter(tag => ownTags[id]?.includes(tag.id)),
}));
const { mountPersonaDetail } = await import('../../../public/scripts/sillybunny-persona-detail.js');
const { personaDraftKey } = await import('../../../public/scripts/sillybunny-persona-views.js');
const { createEntryRow } = await import('../../../public/scripts/sillybunny-editor/rows.js');
const { objectNavigation } = await import('../../../public/scripts/sillybunny-editor/object-navigation.js');
const { registerEditorNavigation } = await import('../../../public/scripts/sillybunny-editor/navigation.js');
const navigate = jest.spyOn(objectNavigation, 'navigate');
const openCharacter = jest.fn(async () => true);
const openGroup = jest.fn(async () => true);
objectNavigation.register('world-info', { open: async target => { openWorldInfoEditor(target.id); return true; } });
objectNavigation.register('character-editor', { open: openCharacter });
objectNavigation.register('group-editor', { open: openGroup });
objectNavigation.register('persona-editor', { open: async () => true });
const model = await import('../../../public/scripts/sillybunny-persona-model.js');
const folderStore = await import('../../../public/scripts/sillybunny-folders.js');
const mounted = [];
let recoveryActions;

function descriptor(overrides = {}) {
    return {
        title: 'Original title', description: 'Base description', position: 0, depth: 2, role: 0,
        appendices: [{ id: 'note-1', name: 'Note one', description: 'Note content' }],
        connections: [], lorebook: '', activeAppendices: {}, extension: { preserved: true }, ...overrides,
    };
}

function mount(options = {}) {
    const host = document.createElement('div');
    document.body.append(host);
    const callbacks = { requestClose: jest.fn(), onSaved: jest.fn(), onStateChange: jest.fn() };
    const controller = mountPersonaDetail({ host, avatarId: 'first.png', ...callbacks, ...options });
    const unregister = registerEditorNavigation({
        session: { isOpen: () => true, isDirty: controller.isDirty, save: controller.save, discard: controller.discard, flushDraft: () => {} },
        isActive: () => host.isConnected, close: callbacks.requestClose, escape: false,
    });
    const destroy = controller.destroy;
    controller.destroy = (...args) => { unregister(); destroy(...args); };
    mounted.push(controller);
    return { host, controller, ...callbacks };
}

test('ordinary metadata/state refreshes keep avatar URLs stable; overwrites invalidate once', () => {
    const { host, controller } = mount();
    const image = host.querySelector('img');
    const original = image.getAttribute('src');
    controller.refresh('persona', 'first.png');
    controller.refresh('states');
    expect(image.getAttribute('src')).toBe(original);
    controller.refresh('avatar', 'first.png');
    expect(image.getAttribute('src')).not.toBe(original);
    const overwritten = image.getAttribute('src');
    jest.advanceTimersByTime(1);
    controller.refresh('persona', 'first.png');
    expect(image.getAttribute('src')).toBe(overwritten);
});

test('connections show the character and group subtitle used by their library rows', () => {
    state.persona_descriptions['first.png'].connections = [{ type: 'character', id: 'alice.png' }, { type: 'group', id: 'group-1' }];
    const { host } = mount();
    expect([...host.querySelectorAll('.sb-persona-connections .ds-entity-row__subtitle')].map(node => node.textContent)).toEqual(['Navigator', 'Alice, Bob']);
});

test('a character connection keeps its chat-switch description as its library subtitle changes', async () => {
    const { characters } = await import('../../../public/script.js');
    const card = { name: 'Alice', avatar: 'other-alice.png', creatorNotes: '' };
    characters.push(card);
    try {
        state.persona_descriptions['first.png'].connections = [{ type: 'character', id: card.avatar }];
        const { host, controller } = mount();
        const row = host.querySelector('[data-sb-editor-field="connection"]');
        const hint = 'Opens the character and its chat';
        for (const notes of ['', 'Navigator', '']) {
            card.creatorNotes = notes;
            controller.refresh('states');
            expect(row.querySelector('.ds-entity-row__subtitle').textContent).toBe(notes || hint);
            const descriptions = row.getAttribute('aria-describedby').split(' ').map(id => document.getElementById(id));
            expect(descriptions.map(node => node.textContent)).toEqual(notes ? [notes, hint] : [hint]);
            expect(descriptions.at(-1).hidden).toBe(Boolean(notes));
            expect(descriptions.every(node => row.contains(node))).toBe(true);
        }
    } finally {
        characters.pop();
    }
});

test('destroy releases row reservations owned by the Persona detail', () => {
    const { host, controller } = mount();
    const marker = createEntryRow({ label: 'Marker', field: 'marker' });
    const nextId = `sb-row-${Number(marker.control.id.split('-').at(-1)) + 1}`;
    const reserved = createEntryRow({ label: 'Reserved', field: 'reserved', id: nextId });
    host.firstElementChild.append(reserved.row);
    controller.destroy();
    const next = createEntryRow({ label: 'Next', field: 'next' });
    expect(next.control.id).toBe(nextId);
    marker.destroy();
    next.destroy();
});

test('deleting a scenario note releases its row reservations before the editor closes', () => {
    const { host } = mount();
    const marker = createEntryRow({ label: 'Marker', field: 'marker' });
    const nextId = `sb-row-${Number(marker.control.id.split('-').at(-1)) + 1}`;
    const reserved = createEntryRow({ label: 'Reserved', field: 'reserved', id: nextId });
    const note = host.querySelector('[data-sb-editor-field="appendix"]');
    note.append(reserved.row);
    note.querySelector('[data-sb-editor-field="appendix-delete"]').click();
    const next = createEntryRow({ label: 'Next', field: 'next' });
    expect(next.control.id).toBe(nextId);
    marker.destroy();
    next.destroy();
});

function field(host, id) {
    const row = host.querySelector(`[data-sb-editor-field="${id}"]`);
    // A text-area field's label row holds its Expand button before the textarea.
    return row?.matches('input, textarea') ? row : row?.querySelector('input, textarea, select, button:not(.editor_maximize)');
}

function edit(host, id, value, type = 'input') {
    const control = field(host, id);
    if (control.type === 'checkbox') control.checked = value;
    else control.value = value;
    control.dispatchEvent(new Event(type, { bubbles: true }));
    return control;
}

function choose(host, id, value) {
    host.querySelector(`[data-sb-editor-field="${id}"] button`).click();
    const options = id === 'position' ? model.POSITION_OPTIONS : model.ROLE_OPTIONS;
    const index = options.findIndex(option => Number(option.value) === value);
    document.querySelectorAll('.sb-persona-property-option')[index].click();
}

function keydown(target, key, extra = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
    target.dispatchEvent(event);
    return event;
}

function stored(id = 'first.png') {
    return JSON.parse(localStorage.getItem(personaDraftKey(id)));
}

function backup() {
    window.dispatchEvent(new Event('pagehide'));
}

async function settle() {
    await jest.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function () { this.removeAttribute('open'); };
    objectNavigation.clear();
    popupShow.mockReset();
    document.body.replaceChildren();
    localStorage.clear();
    activeId = 'first.png';
    defaultId = '';
    chatLock = '';
    appendixScope = { key: 'alice.png', kind: 'character' };
    currentConnection = { type: 'character', id: 'alice.png' };
    state = { personas: { 'first.png': 'First', 'other.png': 'Other' }, persona_descriptions: {
        'first.png': descriptor(), 'other.png': descriptor({ description: 'Other base', title: 'Other title' }),
    } };
    deps = { state, isActive: id => activeId === id, project: jest.fn(), setUserName: jest.fn(),
        save: jest.fn(async () => true), emit: jest.fn(async () => {}), events: { PERSONA_UPDATED: 'updated', PERSONA_RENAMED: 'renamed' } };
    recoveryActions = new Map();
    ownTags = {};
    let folderId = 0;
    folderStore.configureFolderStore({
        powerUser: { sb_folders: folderStore.normalizeFoldersData(null) }, saveSettingsDebounced: jest.fn(), idFactory: () => `folder-${++folderId}`,
    });
    global.structuredClone ??= value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    window.matchMedia = jest.fn(() => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() }));
    const jqueryHandlers = new WeakMap();
    global.$ = target => {
        const api = {
            on(name, handler) {
                const type = name.split('.')[0];
                jqueryHandlers.set(target, { type, handler });
                target.addEventListener(type, handler);
                return api;
            },
            off() {
                const registered = jqueryHandlers.get(target);
                if (registered) target.removeEventListener(registered.type, registered.handler);
                jqueryHandlers.delete(target);
                return api;
            },
            val(value) { target.value = value; return api; },
            trigger(type) {
                const registered = jqueryHandlers.get(target);
                if (registered?.type === type) registered.handler();
                return api;
            },
        };
        return api;
    };
    global.toastr = { error: jest.fn(), clear: jest.fn(), info: jest.fn(() => ({
        find: selector => ({ on: (_type, handler) => recoveryActions.set(selector, handler) }),
    })) };
});

afterEach(() => {
    for (const controller of mounted.splice(0)) controller.destroy();
    jest.useRealTimers();
});

describe('Persona detail structure and explicit content edits', () => {
    test('mirrors the header, action classes, section order and unique macro-aware expand target', () => {
        const { host, controller } = mount();
        const header = host.querySelector('.sb-persona-entry-header');
        expect(header.classList.contains('sb-editor-header')).toBe(true);
        expect([...header.children].map(node => node.className)).toEqual([
            'menu_button menu_button_icon sb-persona-detail-back sb-editor-icon-button sb-header-icon-button', 'sb-persona-entry-name',
            'sb-editor-dirty sb-persona-entry-dirty', 'sb-editor-tokens sb-persona-entry-tokens',
            expect.stringContaining('sb-persona-entry-modes'), 'menu_button menu_button_icon sb-persona-entry-mode-toggle sb-editor-icon-button sb-header-icon-button',
            'sb-persona-entry-actions', 'sb-editor-action sb-editor-action--secondary sb-persona-entry-cancel',
            'sb-editor-action sb-editor-action--primary sb-persona-entry-save',
        ]);
        expect(controller.focusTarget()).toBe(field(host, 'name'));
        expect([...host.querySelectorAll('[data-sb-section]')].map(node => node.dataset.sbSection)).toEqual(['identity', 'description', 'notes', 'connections', 'lorebook']);
        const summaryRow = host.querySelector('.sb-persona-properties').previousElementSibling;
        expect(summaryRow.className).toBe('sb-editor-summary-row');
        expect(summaryRow.querySelector(':scope > .sb-persona-property-summary')).not.toBeNull();
        const description = field(host, 'description');
        expect(description.hasAttribute('data-macros')).toBe(true);
        expect(host.querySelector('.editor_maximize').dataset.for).toBe(description.id);
        expect(host.querySelector('.editor_maximize').title).toBe('Expand the Editor');
        expect(host.querySelector('.sb-editor-label-row > .editor_maximize')).not.toBeNull();
        expect(host.querySelector('.sb-persona-entry-footer')).toBeNull();
        const other = mount({ avatarId: 'other.png' });
        expect(field(other.host, 'description').id).not.toBe(description.id);
        expect(host.querySelector('.ds-row-expander__toggle').getAttribute('aria-expanded')).toBe('false');
        expect(controller.isDirty()).toBe(false);
    });

    test('the header count follows the effective description and the summary row repeats it for a phone', async () => {
        const { host } = mount();
        await jest.advanceTimersByTimeAsync(300);
        expect(host.querySelector('.sb-persona-entry-header > .sb-persona-entry-tokens').textContent).toBe('12 Tokens');
        expect(host.querySelector('.sb-editor-summary-row > .sb-editor-tokens--row').textContent).toBe('12 Tokens');
        const more = host.querySelector('.sb-persona-entry-more');
        expect(more.title).toBe('Persona Actions');
        expect(more.getAttribute('aria-label')).toBe('Persona Actions');
        expect(host.querySelector('.sb-persona-entry-cancel').title).toBe('Cancel');
        expect(host.querySelector('.sb-persona-entry-save').title).toBe('Save');
    });

    test('name/title/description stay detached until Save, and unknown keys survive', async () => {
        const { host, controller, onSaved } = mount();
        edit(host, 'name', 'Changed');
        edit(host, 'title', 'Changed title');
        edit(host, 'description', 'Changed text');
        expect(state.personas['first.png']).toBe('First');
        expect(state.persona_descriptions['first.png'].description).toBe('Base description');
        expect(controller.isDirty()).toBe(true);
        expect(host.querySelector('.sb-persona-entry-dirty').hidden).toBe(false);
        expect(await controller.save()).toBe(true);
        expect(state.personas['first.png']).toBe('Changed');
        expect(state.persona_descriptions['first.png']).toMatchObject({ title: 'Changed title', description: 'Changed text', extension: { preserved: true } });
        expect(deps.save).toHaveBeenCalledTimes(1);
        expect(onSaved).toHaveBeenCalledWith({ avatarId: 'first.png', created: false });
        expect(controller.isDirty()).toBe(false);
    });

    test('empty name is invalid and cannot save; Cancel restores all content', async () => {
        const { host, controller } = mount();
        edit(host, 'name', '   ');
        edit(host, 'description', 'Not saved');
        expect(field(host, 'name').getAttribute('aria-invalid')).toBe('true');
        const error = host.querySelector('.sb-persona-entry-error');
        expect(error.hidden).toBe(false);
        expect(error.textContent).toBe('Name required');
        expect(field(host, 'name').getAttribute('aria-describedby')).toBe(error.id);
        expect(host.querySelector('.sb-persona-entry-save').disabled).toBe(true);
        expect(await controller.save()).toBe(false);
        host.querySelector('.sb-persona-entry-cancel').click();
        expect(field(host, 'name').value).toBe('First');
        expect(field(host, 'description').value).toBe('Base description');
        expect(controller.isDirty()).toBe(false);
    });

    test('depth and role appear only at depth, and bar values save through model parsing', async () => {
        const { host, controller } = mount();
        expect(host.querySelector('[data-sb-editor-field="depth"]').hidden).toBe(true);
        choose(host, 'position', 4);
        expect(host.querySelector('[data-sb-editor-field="depth"]').hidden).toBe(false);
        expect(host.querySelector('[data-sb-editor-field="role"]').hidden).toBe(false);
        edit(host, 'depth', '7.9');
        choose(host, 'role', 2);
        expect(host.querySelector('.sb-persona-property-summary').textContent).toContain('Depth 7');
        expect(host.querySelector('.sb-persona-property-summary').getAttribute('aria-label')).toBe(`Persona Properties: ${host.querySelector('.sb-persona-property-summary').textContent.replace(/\s*›$/, '')}`);
        expect(host.querySelector('[data-sb-editor-field="position"] > button').getAttribute('aria-label')).toBe('Position: In-chat @ Depth');
        expect(host.querySelector('[data-sb-editor-field="role"] > button').getAttribute('aria-label')).toBe('Role: Assistant');
        expect(await controller.save()).toBe(true);
        expect(state.persona_descriptions['first.png']).toMatchObject({ position: 4, depth: 7, role: 2 });
        choose(host, 'position', 9);
        expect(host.querySelector('[data-sb-editor-field="role"]').hidden).toBe(true);
    });

    test('properties dialog and dropdown toggle, retain controls, and consume Escape', async () => {
        const { host, requestClose } = mount();
        const summary = host.querySelector('.sb-persona-property-summary');
        const position = field(host, 'position');
        summary.focus();
        summary.click();
        const dialog = document.querySelector('.sb-persona-properties-dialog');
        expect(dialog).not.toBeNull();
        expect(field(dialog, 'position')).toBe(position);
        choose(dialog, 'position', 4);
        const depth = field(dialog, 'depth');
        depth.focus();
        edit(dialog, 'depth', '8');
        expect(field(dialog, 'depth').value).toBe('8');
        expect(field(dialog, 'depth')).toBe(depth);
        const outer = jest.fn();
        document.body.addEventListener('keydown', outer);
        const escape = keydown(depth, 'Escape');
        expect(escape.defaultPrevented).toBe(true);
        await settle();
        expect(document.querySelector('.sb-persona-properties-dialog')).toBeNull();
        expect(field(host, 'depth')).toBe(depth);
        expect(field(host, 'depth').value).toBe('8');
        expect(summary.getAttribute('aria-expanded')).toBe('false');
        expect(outer).not.toHaveBeenCalled();
        expect(requestClose).not.toHaveBeenCalled();
        document.body.removeEventListener('keydown', outer);
        summary.click();
        summary.click();
        await settle();
        expect(document.querySelector('.sb-persona-properties-dialog')).toBeNull();
        position.click();
        expect(document.querySelector('.sb-persona-property-popover')).not.toBeNull();
        position.click();
        expect(document.querySelector('.sb-persona-property-popover')).toBeNull();
    });

    test('expanded editor jQuery writeback saves; preview composes active notes as safe text', async () => {
        state.persona_descriptions['first.png'].activeAppendices['alice.png'] = ['note-1'];
        const { host, controller } = mount();
        $(field(host, 'description')).val('<img src=x>').trigger('input');
        host.querySelector('.sb-persona-entry-mode-toggle').click();
        const preview = host.querySelector('.sb-persona-entry-preview');
        expect(preview.textContent).toBe('<img src=x>\n\n(Note one)\nNote content');
        expect(preview.querySelector('img')).toBeNull();
        expect(host.querySelector('.editor_maximize').hidden).toBe(true);
        expect(await controller.save()).toBe(true);
        expect(state.persona_descriptions['first.png'].description).toBe('<img src=x>');
        expect(preview.hidden).toBe(true);
    });
});

describe('Scenario notes and immediate state', () => {
    test('blank note names disable Save and mark only the offending input invalid immediately', async () => {
        const { host, controller } = mount();
        host.querySelector('[data-sb-editor-field="appendix-add"]').click();
        const notes = host.querySelectorAll('[data-sb-editor-field="appendix"]');
        edit(notes[1], 'appendix-name', '  ');
        expect(field(notes[1], 'appendix-name').getAttribute('aria-invalid')).toBe('true');
        expect(field(notes[0], 'appendix-name').getAttribute('aria-invalid')).toBe('false');
        expect(field(host, 'name').getAttribute('aria-invalid')).toBe('false');
        expect(notes[1].querySelector('.ds-row-entry__error').textContent).toBe('Label required');
        expect(notes[0].querySelector('.ds-row-entry__error')).toBeNull();
        expect(host.querySelector('.sb-persona-entry-error').hidden).toBe(true);
        expect(host.querySelector('.sb-persona-entry-save').disabled).toBe(true);
        expect(await controller.save()).toBe(false);
        expect(deps.save).not.toHaveBeenCalled();
        edit(notes[1], 'appendix-name', ' Named ');
        expect(field(notes[1], 'appendix-name').getAttribute('aria-invalid')).toBe('false');
        expect(notes[1].querySelector('.ds-row-entry__error')).toBeNull();
        expect(host.querySelector('.sb-persona-entry-save').disabled).toBe(false);
        expect(await controller.save()).toBe(true);
        expect(state.persona_descriptions['first.png'].appendices[1].name).toBe('Named');
    });

    test('a scenario note text is a text-area field: label row with Expand, same textarea and draft binding', () => {
        const { host, controller } = mount();
        const [note] = host.querySelectorAll('[data-sb-editor-field="appendix"]');
        const textarea = field(note, 'appendix-description');
        const row = note.querySelector('.ds-row-textarea[data-sb-editor-field="appendix-description"]');
        const expand = row.querySelector(':scope > .sb-editor-label-row > .editor_maximize');
        expect(textarea.classList.contains('sb-persona-note-textarea')).toBe(true);
        expect(row.querySelector('label').htmlFor).toBe(textarea.id);
        expect(row.querySelector('label').textContent).toBe('Scenario Note Text');
        expect(expand.dataset.for).toBe(textarea.id);
        expect(expand.title).toBe('Expand the Editor');
        $(textarea).val('Written in the expanded editor').trigger('input');
        expect(controller.isDirty()).toBe(true);
    });

    test('note content add/edit/delete is draft-only and Cancel restores the library', async () => {
        const { host, controller } = mount();
        host.querySelector('[data-sb-editor-field="appendix-add"]').click();
        const notes = host.querySelectorAll('[data-sb-editor-field="appendix"]');
        expect(notes).toHaveLength(2);
        edit(notes[1], 'appendix-name', 'New note');
        edit(notes[1], 'appendix-description', 'New content');
        expect(state.persona_descriptions['first.png'].appendices).toHaveLength(1);
        expect(controller.isDirty()).toBe(true);
        notes[0].querySelector('[data-sb-editor-field="appendix-delete"]').click();
        expect(await controller.save()).toBe(true);
        expect(state.persona_descriptions['first.png'].appendices).toEqual([{ id: expect.any(String), name: 'New note', description: 'New content' }]);
        host.querySelector('[data-sb-editor-field="appendix-add"]').click();
        controller.discard();
        expect(host.querySelectorAll('[data-sb-editor-field="appendix"]')).toHaveLength(1);
    });

    test('note activation is immediate, new notes wait for Save, and inactive personas have no switches', async () => {
        const { host, controller } = mount();
        edit(host, 'appendix-active', true, 'change');
        await settle();
        expect(setPersonaAppendicesActive).toHaveBeenCalledWith('first.png', ['note-1']);
        expect(controller.isDirty()).toBe(false);
        host.querySelector('[data-sb-editor-field="appendix-add"]').click();
        const added = host.querySelectorAll('[data-sb-editor-field="appendix-active"]')[1];
        expect(added.querySelector('input').disabled).toBe(true);
        await controller.save();
        expect(host.querySelectorAll('[data-sb-editor-field="appendix-active"]')[1].querySelector('input').disabled).toBe(false);
        activeId = 'other.png';
        controller.refresh('states');
        expect([...host.querySelectorAll('[data-sb-editor-field="appendix-active"]')].every(node => node.hidden)).toBe(true);
    });

    test('the Scenario Notes description is one string chosen by use and by scope', () => {
        const { host, controller } = mount();
        const notes = host.querySelector('[data-sb-section="notes"] .ds-pref-group-subtitle');
        expect(notes.textContent).toBe('Notes switched on apply to Alice');
        appendixScope = { key: 'group-1', kind: 'group' };
        controller.refresh('states');
        expect(notes.textContent).toBe('Notes switched on apply to Test group');
        appendixScope = { key: 'default', kind: 'default' };
        controller.refresh('states');
        expect(notes.textContent).toBe('Notes switched on apply when no character or group is open');
        activeId = 'other.png';
        controller.refresh('states');
        expect(notes.textContent).toBe('Notes apply only while this persona is in use');
    });

    test('a new scenario note is named by its place in the list', () => {
        const { host } = mount();
        host.querySelector('[data-sb-editor-field="appendix-add"]').click();
        host.querySelector('[data-sb-editor-field="appendix-add"]').click();
        const names = [...host.querySelectorAll('[data-sb-editor-field="appendix"]')].map(note => field(note, 'appendix-name').value);
        expect(names).toEqual(['Note one', 'Scenario Note 2', 'Scenario Note 3']);
    });

    test('Import shows the first line when the source persona has no title', () => {
        Object.assign(state.persona_descriptions['other.png'], { title: '', description: 'Navigator\nMore details' });
        const { host } = mount();
        host.querySelector('[data-sb-editor-field="appendix-import"]').click();
        expect(openPicker.mock.calls.at(-1)[0].items).toEqual([{ value: 'other.png', label: 'Other', subtitle: 'Navigator' }]);
    });

    test('Import uses the shared picker and copies only the source base description', () => {
        const { host, controller } = mount();
        host.querySelector('[data-sb-editor-field="appendix-import"]').click();
        const options = openPicker.mock.calls.at(-1)[0];
        expect(options.items).toEqual([{ value: 'other.png', label: 'Other', subtitle: 'Other title' }]);
        options.onSelect('other.png');
        const note = host.querySelectorAll('[data-sb-editor-field="appendix"]')[1];
        expect(field(note, 'appendix-name').value).toBe('Other');
        expect(field(note, 'appendix-description').value).toBe('Other base');
        expect(state.persona_descriptions['first.png'].appendices).toHaveLength(1);
        expect(controller.isDirty()).toBe(true);
    });

    test('note IDs stay unique after remove/add and Save retains expanded controls and focus', async () => {
        const { host, controller } = mount();
        host.querySelector('[data-sb-editor-field="appendix-add"]').click();
        host.querySelector('[data-sb-editor-field="appendix-add"]').click();
        host.querySelector('[data-sb-editor-field="appendix-delete"]').click();
        host.querySelector('[data-sb-editor-field="appendix-add"]').click();
        const textareas = [...host.querySelectorAll('.sb-persona-note-textarea')];
        expect(new Set(textareas.map(node => node.id)).size).toBe(textareas.length);
        const note = host.querySelector('[data-sb-editor-field="appendix"]');
        const toggle = note.querySelector(':scope > .ds-row-expander__header > .ds-row-expander__toggle');
        if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
        const input = field(note, 'appendix-name');
        input.focus();
        edit(note, 'appendix-name', 'Kept open');
        expect(await controller.save()).toBe(true);
        expect(field(note, 'appendix-name')).toBe(input);
        expect(document.activeElement).toBe(input);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
    });

    test('default, chat lock, character links, and remove apply immediately without consuming draft edits', async () => {
        const { host, controller } = mount();
        edit(host, 'description', 'Unsaved');
        edit(host, 'default', true, 'change');
        await settle();
        edit(host, 'chatLock', true, 'change');
        await settle();
        edit(host, 'characterConnection', true, 'change');
        await settle();
        expect(setPersonaDefault).toHaveBeenCalledWith('first.png', true);
        expect(setPersonaChatLock).toHaveBeenCalledWith('first.png', true);
        expect(setPersonaCharacterConnection).toHaveBeenCalledWith('first.png', true);
        expect(host.querySelector('.sb-persona-connections').textContent).toContain('Alice');
        host.querySelector('.sb-persona-connection-remove').click();
        await settle();
        expect(removePersonaConnection).toHaveBeenCalledWith('first.png', currentConnection);
        expect(navigate).not.toHaveBeenCalled();
        expect(controller.isDirty()).toBe(true);
        controller.discard();
        expect(defaultId).toBe('first.png');
        expect(chatLock).toBe('first.png');
        expect(field(host, 'description').value).toBe('Base description');
        expect(deps.save).not.toHaveBeenCalled();
    });

    test('Use This Persona is in the menu and is immediate; chat lock and absent current connection are insensitive', async () => {
        activeId = 'other.png';
        currentConnection = null;
        const { host, controller } = mount();
        expect(field(host, 'chatLock').disabled).toBe(true);
        expect(field(host, 'characterConnection').disabled).toBe(true);
        host.querySelector('.sb-persona-entry-more').click();
        openActionMenu.mock.calls.at(-1)[0].sections[0].items.find(item => item.label === 'Use This Persona').onSelect();
        await settle();
        expect(usePersona).toHaveBeenCalledWith('first.png');
        expect(field(host, 'chatLock').disabled).toBe(false);
        expect(controller.isDirty()).toBe(false);
    });

    test('lorebook picker lists None and books, links immediately and opens World Info', async () => {
        const { host, controller } = mount();
        host.querySelector('.sb-persona-lorebook-picker').click();
        const options = openPicker.mock.calls.at(-1)[0];
        expect(options.items.map(item => item.value)).toEqual(['', 'Book A', 'Book B']);
        options.onSelect('Book B');
        await settle();
        expect(setPersonaLorebook).toHaveBeenCalledWith('first.png', 'Book B');
        expect(controller.isDirty()).toBe(false);
        expect(host.querySelector('[data-sb-editor-field="lorebook-open"]').textContent).toBe('Open Lorebook');
        host.querySelector('[data-sb-editor-field="lorebook-open"]').click();
        await settle();
        expect(openWorldInfoEditor).toHaveBeenCalledWith('Book B');
        expect(navigate).toHaveBeenCalledWith({ kind: 'world-info', id: 'Book B' }, {
            from: { kind: 'persona-editor', id: 'first.png', section: 'lorebook' },
        });
    });

    describe('Tags field', () => {
        const row = host => host.querySelector('[data-sb-editor-field="tags"]');
        const trigger = host => row(host).querySelector('.ds-select-row__trigger');
        const names = host => row(host).querySelector('.ds-row-subtitle').textContent;

        beforeEach(() => {
            ownTags = { 'first.png': ['noir'] };
            allTags.length = 2;
            globalThis.SillyTavern = { getContext: () => ({ tags: allTags }) };
        });

        afterEach(() => { delete globalThis.SillyTavern; });

        test('names the tags of the persona, ticks them first, and a pick applies at once and leaves the draft clean', () => {
            const { host, controller } = mount();
            expect(row(host).closest('[data-sb-section="identity"]')).not.toBeNull();
            expect([names(host), trigger(host).textContent]).toEqual(['Noir', '1']);
            trigger(host).click();
            const picker = openPicker.mock.calls.at(-1)[0];
            expect(picker.items.map(item => item.label)).toEqual(['Noir', 'Hero']);
            picker.onSelect('hero');
            expect(ownTags['first.png']).toEqual(['noir', 'hero']);
            controller.refresh('persona', 'first.png');
            expect([names(host), trigger(host).textContent]).toEqual(['Hero, Noir', '2']);
            picker.onSelect('noir');
            expect(ownTags['first.png']).toEqual(['hero']);
            expect(controller.isDirty()).toBe(false);
        });

        test('a search that names no tag makes one', () => {
            const { host, controller } = mount();
            trigger(host).click();
            openPicker.mock.calls.at(-1)[0].create.onCreate('Villain');
            controller.refresh('persona', 'first.png');
            expect(names(host)).toBe('Noir, Villain');
        });

        test('is disabled while a new persona has no record to hold tags', () => {
            const { host } = mount({ avatarId: null, mode: 'create' });
            expect(trigger(host).disabled).toBe(true);
        });
    });

    describe('Folder field', () => {
        const row = host => host.querySelector('[data-sb-editor-field="folder"]');
        const trigger = host => row(host).querySelector('.ds-select-row__trigger');

        test('is a select row in Identity that lists No folder and the folders, and shows the stored one', () => {
            const cast = folderStore.createFolder('personas', 'Cast');
            folderStore.createFolder('personas', 'Crew');
            folderStore.setFolder('personas', ['first.png'], cast.id);
            const { host } = mount();
            expect(row(host).closest('[data-sb-section="identity"]')).not.toBeNull();
            expect(row(host).classList.contains('ds-select-row')).toBe(true);
            expect(row(host).querySelector('.ds-select-row__native')).not.toBeNull();
            expect(row(host).querySelector('.ds-row-label').textContent).toBe('Folder');
            expect(trigger(host).textContent).toBe('Cast');
            trigger(host).click();
            const options = openPicker.mock.calls.at(-1)[0];
            expect(options.items.map(item => [item.value, item.label])).toEqual([['', 'No folder'], [cast.id, 'Cast'], ['folder-2', 'Crew']]);
            expect(options.searchLabel).toBe('Search');
            expect(options.emptyText).toBe('No Results');
        });

        test('choosing a folder in the picker files the persona at once and leaves the draft clean', () => {
            const cast = folderStore.createFolder('personas', 'Cast');
            const { host, controller } = mount();
            trigger(host).click();
            openPicker.mock.calls.at(-1)[0].onSelect(cast.id);
            expect(folderStore.getFolderId('personas', 'first.png')).toBe(cast.id);
            expect(trigger(host).textContent).toBe('Cast');
            expect(controller.isDirty()).toBe(false);
            expect(state.persona_descriptions['first.png']).not.toHaveProperty('folder');
            trigger(host).click();
            openPicker.mock.calls.at(-1)[0].onSelect('');
            expect(folderStore.getFolderId('personas', 'first.png')).toBeNull();
            expect(trigger(host).textContent).toBe('No folder');
        });

        test('follows a folder that is created, renamed or filed from elsewhere', () => {
            const { host, controller } = mount();
            const cast = folderStore.createFolder('personas', 'Cast');
            controller.refresh('folders');
            folderStore.setFolder('personas', ['first.png'], cast.id);
            controller.refresh('folders');
            expect(trigger(host).textContent).toBe('Cast');
            folderStore.renameFolder('personas', cast.id, 'Crew');
            controller.refresh('folders');
            expect(trigger(host).textContent).toBe('Crew');
            folderStore.deleteFolder('personas', cast.id);
            controller.refresh('folders');
            expect(trigger(host).textContent).toBe('No folder');
        });

        test('is disabled while a new persona has no record to file', () => {
            const { host } = mount({ avatarId: null, mode: 'create' });
            expect(trigger(host).disabled).toBe(true);
        });

        test('a folder deleted behind the open picker resyncs instead of throwing', () => {
            const cast = folderStore.createFolder('personas', 'Cast');
            const { host } = mount();
            trigger(host).click();
            const options = openPicker.mock.calls.at(-1)[0];
            folderStore.deleteFolder('personas', cast.id);
            expect(() => options.onSelect(cast.id)).not.toThrow();
            expect(folderStore.getFolderId('personas', 'first.png')).toBeNull();
            expect(trigger(host).textContent).toBe('No folder');
        });
    });

    test('the Persona Title row says where the title shows and carries no copy marker', () => {
        const { host } = mount();
        const caption = host.querySelector('[data-sb-editor-field="title"] .ds-row-subtitle');
        expect(caption.textContent).toBe('Shown in the persona list instead of the first line of the description');
        expect(caption.hasAttribute('data-sb-copy-placeholder')).toBe(false);
    });

    test.each([
        ['Cancel', 0, false], ['Discard', 2, true], ['Save', 1, true],
    ])('opening a lorebook runs the shared dirty guard: %s', async (_choice, result, leaves) => {
        state.persona_descriptions['first.png'].lorebook = 'Book A';
        popupShow.mockResolvedValueOnce(result);
        const { host, controller, requestClose } = mount();
        edit(host, 'description', 'Unsaved changes');
        host.querySelector('[data-sb-editor-field="lorebook-open"]').click();
        await settle();
        expect(popupShow).toHaveBeenCalledTimes(1);
        expect(openWorldInfoEditor).toHaveBeenCalledTimes(Number(leaves));
        expect(controller.isDirty()).toBe(!leaves);
        expect(requestClose).not.toHaveBeenCalled();
        expect(deps.save).toHaveBeenCalledTimes(Number(result === 1));
        expect(state.persona_descriptions['first.png'].description).toBe(result === 1 ? 'Unsaved changes' : 'Base description');
    });

    test('a failed guard Save does not open the lorebook', async () => {
        state.persona_descriptions['first.png'].lorebook = 'Book A';
        popupShow.mockResolvedValueOnce(1);
        deps.save.mockResolvedValueOnce(false);
        const { host, controller } = mount();
        edit(host, 'description', 'Unsaved changes');
        host.querySelector('[data-sb-editor-field="lorebook-open"]').click();
        await settle();
        expect(openWorldInfoEditor).not.toHaveBeenCalled();
        expect(controller.isDirty()).toBe(true);
    });

    test('the avatar of a character connection is lazy before it has an address, and is the small thumbnail', () => {
        state.persona_descriptions['first.png'].connections = [{ type: 'character', id: 'alice.png' }, { type: 'character', id: 'gone.png' }];
        const order = [];
        const create = document.createElement.bind(document);
        const spy = jest.spyOn(document, 'createElement').mockImplementation(tag => {
            const element = create(tag);
            if (tag === 'img') {
                for (const name of ['loading', 'decoding', 'src']) {
                    let value;
                    Object.defineProperty(element, name, { configurable: true, get: () => value, set: next => { order.push(name); value = next; } });
                }
            }
            return element;
        });
        const { host } = mount();
        spy.mockRestore();

        const [known, gone] = [...host.querySelectorAll('.sb-persona-connection-avatar')];
        expect(order.slice(-6)).toEqual(['loading', 'decoding', 'src', 'loading', 'decoding', 'src']);
        expect(known.loading).toBe('lazy');
        expect(known.src).toBe('/small/avatar/alice.png');
        expect(gone.loading).toBe('lazy');
        expect(gone.src).toBe('/default.png');
    });

    test.each(['click', 'Enter', ' '])('character connection %s navigates with a chat-switch notice and stable origin', async activation => {
        state.persona_descriptions['first.png'].connections = [{ type: 'character', id: 'alice.png' }];
        const { host } = mount();
        const row = host.querySelector('[data-sb-editor-field="connection"]');
        expect(row.querySelector('.ds-entity-row__subtitle').textContent).toBe('Navigator');
        expect(row.querySelector('.ds-entity-row__chevron')).not.toBeNull();
        if (activation === 'click') row.querySelector('.ds-entity-row__title').click();
        else keydown(row, activation);
        await settle();
        expect(navigate).toHaveBeenCalledWith({ kind: 'character-editor', id: 'alice.png', via: 'persona' }, {
            from: { kind: 'persona-editor', id: 'first.png', section: 'connections' },
        });
        expect(openCharacter).toHaveBeenCalledTimes(1);
        expect(removePersonaConnection).not.toHaveBeenCalled();
    });

    test('group connection routes without a chat-switch notice; remove key events never navigate', async () => {
        state.persona_descriptions['first.png'].connections = [{ type: 'group', id: 'group-1' }];
        const { host, controller } = mount();
        const row = host.querySelector('[data-sb-editor-field="connection"]');
        expect(row.querySelector('.ds-entity-row__subtitle').textContent).toBe('Alice, Bob');
        keydown(row.querySelector('button'), 'Enter');
        keydown(row.querySelector('button'), ' ');
        expect(navigate).not.toHaveBeenCalled();
        row.click();
        await settle();
        expect(navigate).toHaveBeenCalledWith({ kind: 'group-editor', id: 'group-1' }, {
            from: { kind: 'persona-editor', id: 'first.png', section: 'connections' },
        });
        controller.refresh('states');
        expect(host.querySelector('[data-sb-editor-field="connection"]')).toBe(row);
    });

    test('connection navigation uses the shared leave guard and Cancel keeps the draft and origin', async () => {
        state.persona_descriptions['first.png'].connections = [{ type: 'character', id: 'alice.png' }];
        popupShow.mockResolvedValueOnce(0);
        const { host, controller } = mount();
        edit(host, 'description', 'Unsaved changes');
        host.querySelector('[data-sb-editor-field="connection"]').click();
        await settle();
        expect(popupShow).toHaveBeenCalledTimes(1);
        expect(openCharacter).not.toHaveBeenCalled();
        expect(controller.isDirty()).toBe(true);
        expect(objectNavigation.depth).toBe(0);
    });

    test('detail menu matches rare actions, hides Sync when inactive, and confirmed Delete closes cleanly', async () => {
        const { host, controller, requestClose } = mount();
        edit(host, 'description', 'Unsaved');
        host.querySelector('.sb-persona-entry-more').click();
        const items = openActionMenu.mock.calls.at(-1)[0].sections[0].items;
        expect(items.map(item => item.label)).toEqual(['Use This Persona', 'Change Persona Image', 'Create Character Card From Persona', 'Click to Set User Name for All Messages', 'Duplicate Persona', 'Delete Persona']);
        expect(items[0].disabled).toBe(true);
        expect(items.at(-1).danger).toBe(true);
        items[1].onSelect();
        expect(changePersonaImage).toHaveBeenCalledWith('first.png');
        activeId = 'other.png';
        controller.refresh('states');
        host.querySelector('.sb-persona-entry-more').setAttribute('aria-expanded', 'false');
        host.querySelector('.sb-persona-entry-more').click();
        expect(openActionMenu.mock.calls.at(-1)[0].sections[0].items).toHaveLength(5);
        items.at(-1).onSelect();
        await settle();
        expect(deletePersonaRecord).toHaveBeenCalledWith('first.png');
        expect(controller.isDirty()).toBe(false);
        expect(requestClose).toHaveBeenCalledTimes(1);
    });

    test('the menu carries Edit and Preview only while the header has hidden both of its controls', () => {
        const { host } = mount();
        const more = host.querySelector('.sb-persona-entry-more');
        more.click();
        expect(openActionMenu.mock.calls.at(-1)[0].sections).toHaveLength(1);
        host.querySelector('.sb-persona-entry-modes').style.display = 'none';
        host.querySelector('.sb-persona-entry-mode-toggle').style.display = 'none';
        more.setAttribute('aria-expanded', 'false');
        more.click();
        const sections = openActionMenu.mock.calls.at(-1)[0].sections;
        expect(sections[0].items.map(item => item.label)).toEqual(['Preview']);
        sections[0].items[0].onSelect();
        expect(host.querySelector('.sb-persona-entry-preview').hidden).toBe(false);
        more.setAttribute('aria-expanded', 'false');
        more.click();
        expect(openActionMenu.mock.calls.at(-1)[0].sections[0].items.map(item => item.label)).toEqual(['Edit']);
    });
});

describe('Save receipts, creation, backups and concurrency', () => {
    test.each(['discard', 'cancel', 'back'])('failed creation followed by %s silently deletes the provisional persona', async action => {
        const { host, controller, requestClose } = mount({ mode: 'create', avatarId: null });
        edit(host, 'name', 'Created');
        deps.save.mockResolvedValueOnce(false);
        expect(await controller.save()).toBe(false);
        expect(state.personas['new.png']).toBe('Created');
        if (action === 'discard') controller.discard();
        if (action === 'cancel') host.querySelector('.sb-persona-entry-cancel').click();
        if (action === 'back') {
            requestClose.mockImplementation(() => { controller.discard(); controller.destroy(); });
            host.querySelector('.sb-persona-detail-back').click();
        }
        await settle();
        expect(deletePersonaRecord).toHaveBeenCalledWith('new.png', { silent: true });
        expect(state.personas).not.toHaveProperty('new.png');
        expect(state.persona_descriptions).not.toHaveProperty('new.png');
        expect(stored(null)).toBeNull();
    });

    test.each([undefined, { keepDraft: true }])('failed creation survives destroy (%j) and restore retries the same provisional id', async options => {
        const first = mount({ mode: 'create', avatarId: null });
        edit(first.host, 'name', 'Created');
        choose(first.host, 'position', 4);
        deps.save.mockResolvedValueOnce(false);
        expect(await first.controller.save()).toBe(false);
        expect(stored(null).snapshot.provisionalId).toBe('new.png');
        first.controller.destroy(options);
        expect(deletePersonaRecord).not.toHaveBeenCalled();
        expect(stored(null).snapshot.provisionalId).toBe('new.png');
        const second = mount({ mode: 'create', avatarId: null });
        recoveryActions.get('#sb_draft_restore_btn')();
        expect(field(second.host, 'name').value).toBe('Created');
        expect(await second.controller.save()).toBe(true);
        expect(createPersonaRecord).toHaveBeenCalledTimes(1);
        expect(state.persona_descriptions['new.png'].position).toBe(4);
        expect(stored(null)).toBeNull();
    });

    test('discarding a recovered create draft deletes its provisional record even before Restore', async () => {
        const first = mount({ mode: 'create', avatarId: null });
        edit(first.host, 'name', 'Created');
        deps.save.mockResolvedValueOnce(false);
        expect(await first.controller.save()).toBe(false);
        first.controller.destroy();
        mount({ mode: 'create', avatarId: null });
        recoveryActions.get('#sb_draft_discard_btn')();
        await settle();
        expect(deletePersonaRecord).toHaveBeenCalledWith('new.png', { silent: true });
        expect(state.personas).not.toHaveProperty('new.png');
        expect(stored(null)).toBeNull();
    });

    test('recovery creates a replacement only when the provisional record no longer exists', async () => {
        const first = mount({ mode: 'create', avatarId: null });
        edit(first.host, 'name', 'Created');
        deps.save.mockResolvedValueOnce(false);
        expect(await first.controller.save()).toBe(false);
        first.controller.destroy();
        delete state.personas['new.png'];
        delete state.persona_descriptions['new.png'];
        const second = mount({ mode: 'create', avatarId: null });
        recoveryActions.get('#sb_draft_restore_btn')();
        expect(await second.controller.save()).toBe(true);
        expect(createPersonaRecord).toHaveBeenCalledTimes(2);
        expect(stored(null)).toBeNull();
    });

    test('navigation during avatar creation preserves ownership for recovery instead of creating twice', async () => {
        let finishUpload;
        createPersonaRecord.mockImplementationOnce(({ name }) => new Promise(resolve => {
            finishUpload = () => {
                state.personas['pending.png'] = name;
                state.persona_descriptions['pending.png'] = descriptor();
                resolve('pending.png');
            };
        }));
        const first = mount({ mode: 'create', avatarId: null });
        edit(first.host, 'name', 'Created');
        const pending = first.controller.save();
        await Promise.resolve();
        first.controller.destroy({ keepDraft: true });
        finishUpload();
        await pending;
        expect(stored(null).snapshot.provisionalId).toBe('pending.png');
        const second = mount({ mode: 'create', avatarId: null });
        recoveryActions.get('#sb_draft_restore_btn')();
        expect(await second.controller.save()).toBe(true);
        expect(createPersonaRecord).toHaveBeenCalledTimes(1);
        expect(state.personas['pending.png']).toBe('Created');
    });

    test('create starts empty with disabled image/state actions and acknowledges even default-only creation', async () => {
        const { host, controller, onSaved } = mount({ mode: 'create', avatarId: null });
        expect(field(host, 'name').value).toBe('');
        expect(host.querySelector('.sb-persona-change-image').disabled).toBe(true);
        expect(host.querySelector('.sb-persona-entry-save').disabled).toBe(true);
        edit(host, 'name', 'Created');
        edit(host, 'description', 'Created body');
        backup();
        expect(stored(null)).not.toBeNull();
        expect(await controller.save()).toBe(true);
        expect(createPersonaRecord).toHaveBeenCalledWith({ name: 'Created', title: '', description: 'Created body' });
        expect(deps.save).toHaveBeenCalledTimes(1);
        expect(onSaved).toHaveBeenCalledWith({ avatarId: 'new.png', created: true });
        expect(stored(null)).toBeNull();
        expect(controller.isDirty()).toBe(false);
        expect(host.querySelector('.sb-persona-change-image').disabled).toBe(false);
    });

    test('create commits position/depth/role/notes and retry reuses a provisional record', async () => {
        const { host, controller } = mount({ mode: 'create', avatarId: null });
        edit(host, 'name', 'Created');
        choose(host, 'position', 4);
        edit(host, 'depth', '5');
        choose(host, 'role', 1);
        host.querySelector('[data-sb-editor-field="appendix-add"]').click();
        deps.save.mockResolvedValueOnce(false);
        expect(await controller.save()).toBe(false);
        expect(controller.isDirty()).toBe(true);
        expect(await controller.save()).toBe(true);
        expect(createPersonaRecord).toHaveBeenCalledTimes(1);
        expect(state.persona_descriptions['new.png']).toMatchObject({ position: 4, depth: 5, role: 1, appendices: [expect.any(Object)] });
    });

    test('failed acknowledged save rolls back content and stays dirty', async () => {
        const { host, controller } = mount();
        deps.save.mockResolvedValueOnce(false);
        edit(host, 'description', 'Mine');
        expect(await controller.save()).toBe(false);
        expect(controller.isDirty()).toBe(true);
        expect(state.persona_descriptions['first.png'].description).toBe('Base description');
        const message = ['Your changes to “First” remain in the editor', 'Persona could not be saved'];
        expect(global.toastr.error.mock.calls.map(call => call.slice(0, 2))).toEqual([message]);
    });

    test('a save that fails again adds no second message, and the save that works withdraws it', async () => {
        global.toastr = createToastrRecorder();
        const { host, controller } = mount();
        edit(host, 'description', 'Mine');
        for (let attempt = 0; attempt < 2; attempt++) {
            deps.save.mockResolvedValueOnce(false);
            await controller.save();
            expect(global.toastr.lines()).toEqual(['error | Persona could not be saved | Your changes to “First” remain in the editor']);
        }
        expect(await controller.save()).toBe(true);
        expect(global.toastr.live).toEqual([]);
    });

    test('adds nothing to the message that the save of the settings has shown', async () => {
        const { host, controller } = mount();
        deps.save.mockImplementationOnce(async ({ onFailureShown }) => { onFailureShown(); return false; });
        edit(host, 'description', 'Mine');
        expect(await controller.save()).toBe(false);
        expect(controller.isDirty()).toBe(true);
        expect(global.toastr.error).not.toHaveBeenCalled();
    });

    test('later edits during coalesced saves stay dirty against the submitted snapshot', async () => {
        let finish;
        deps.save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const { host, controller } = mount();
        edit(host, 'description', 'Submitted');
        const saving = controller.save();
        expect(controller.save()).toBe(saving);
        await Promise.resolve();
        edit(host, 'description', 'Later edit');
        finish(true);
        expect(await saving).toBe(false);
        expect(field(host, 'description').value).toBe('Later edit');
        expect(stored().snapshot.draft.description).toBe('Later edit');
        controller.discard();
        expect(field(host, 'description').value).toBe('Submitted');
    });

    test('draft keys encode IDs and backups occur every five seconds and on pagehide', async () => {
        expect(personaDraftKey('A / %.png')).toBe('sb-persona-editor-draft-test-user-A%20%2F%20%25.png');
        expect(personaDraftKey(null)).toBe('sb-persona-editor-draft-test-user-new-persona');
        const { host, controller } = mount();
        edit(host, 'description', 'Backup');
        await jest.advanceTimersByTimeAsync(4999);
        expect(stored()).toBeNull();
        await jest.advanceTimersByTimeAsync(1);
        expect(stored().snapshot.draft.description).toBe('Backup');
        expect(stored().snapshot.fingerprint).toBe(model.fingerprint(model.personaToDraft(getPersonaRecord('first.png'))));
        controller.discard();
        expect(stored()).toBeNull();
    });

    test('matching fingerprints offer restore; changed baseline and malformed draft are discarded', () => {
        const first = mount();
        edit(first.host, 'description', 'Recovered');
        first.controller.destroy({ keepDraft: true });
        const second = mount();
        recoveryActions.get('#sb_draft_restore_btn')();
        expect(field(second.host, 'description').value).toBe('Recovered');
        expect(second.controller.isDirty()).toBe(true);
        second.controller.destroy({ keepDraft: true });
        state.persona_descriptions['first.png'].description = 'External';
        global.toastr.info.mockClear();
        mount();
        expect(global.toastr.info).not.toHaveBeenCalled();
        expect(stored()).toBeNull();
        localStorage.setItem(personaDraftKey('first.png'), JSON.stringify({ v: 1, ts: Date.now(), snapshot: { fingerprint: model.fingerprint(model.personaToDraft(getPersonaRecord('first.png'))), draft: { name: 'Broken' } } }));
        mount();
        expect(stored()).toBeNull();
    });

    test('rejecting a stored recovery draft preserves edits made since opening the detail', () => {
        const first = mount();
        edit(first.host, 'description', 'Old backup');
        first.controller.destroy({ keepDraft: true });
        const second = mount();
        edit(second.host, 'description', 'Current edit');
        recoveryActions.get('#sb_draft_discard_btn')();
        expect(field(second.host, 'description').value).toBe('Current edit');
        expect(second.controller.isDirty()).toBe(true);
        expect(stored()).toBeNull();
        expect(deletePersonaRecord).not.toHaveBeenCalled();
    });

    test('clean external changes are adopted, states refresh never overwrites dirty content', () => {
        const { host, controller } = mount();
        state.persona_descriptions['first.png'].description = 'External';
        controller.refresh('persona', 'first.png');
        expect(field(host, 'description').value).toBe('External');
        edit(host, 'description', 'Mine');
        controller.refresh('states');
        expect(field(host, 'description').value).toBe('Mine');
        expect(controller.isDirty()).toBe(true);
        expect(host.querySelector('.sb-persona-entry-banner').hidden).toBe(true);
    });

    test('dirty external changes offer Reload or Keep mine with three-way merge', async () => {
        const { host, controller } = mount();
        edit(host, 'description', 'Mine');
        state.persona_descriptions['first.png'].description = 'External';
        state.persona_descriptions['first.png'].title = 'External title';
        controller.refresh('persona', 'first.png');
        expect(host.querySelector('.sb-persona-entry-banner').hidden).toBe(false);
        expect(host.querySelector('.sb-persona-entry-banner-message').textContent).toBe('This persona changed elsewhere');
        expect(host.querySelector('.sb-persona-entry-keep-mine').textContent).toBe('Keep Edits');
        host.querySelector('.sb-persona-entry-keep-mine').click();
        expect(field(host, 'description').value).toBe('Mine');
        expect(field(host, 'title').value).toBe('External title');
        expect(await controller.save()).toBe(true);
        edit(host, 'description', 'Mine again');
        state.persona_descriptions['first.png'].description = 'Reloaded';
        controller.refresh('persona', 'first.png');
        host.querySelector('.sb-persona-entry-reload').click();
        expect(field(host, 'description').value).toBe('Reloaded');
        expect(controller.isDirty()).toBe(false);
    });

    test('deleted persona drops backups, disables Save, and preserves draft through Save as new', async () => {
        const { host, controller, onSaved } = mount();
        edit(host, 'description', 'Rescue me');
        backup();
        delete state.personas['first.png'];
        delete state.persona_descriptions['first.png'];
        controller.refresh('persona', 'first.png');
        backup();
        expect(stored()).toBeNull();
        expect(host.querySelector('.sb-persona-entry-save').disabled).toBe(true);
        expect(await controller.save()).toBe(false);
        expect(host.querySelector('.sb-persona-entry-banner-message').textContent).toBe('This persona was deleted elsewhere');
        expect(host.querySelector('.sb-persona-entry-save-as-new').textContent).toBe('Save as New Persona');
        host.querySelector('.sb-persona-entry-save-as-new').click();
        await settle();
        expect(state.persona_descriptions['new.png'].description).toBe('Rescue me');
        expect(onSaved).toHaveBeenCalledWith({ avatarId: 'new.png', created: true });
        expect(controller.isDirty()).toBe(false);
    });
});

describe('Keyboard and disposal', () => {
    test.each([{ ctrlKey: true }, { metaKey: true }])('Ctrl/Cmd+S saves without bubbling (%j)', async modifier => {
        const { host } = mount();
        edit(host, 'description', 'Shortcut');
        const outer = jest.fn();
        document.body.addEventListener('keydown', outer);
        const event = keydown(field(host, 'description'), 's', modifier);
        await settle();
        expect(event.defaultPrevented).toBe(true);
        expect(outer).not.toHaveBeenCalled();
        expect(deps.save).toHaveBeenCalledTimes(1);
        document.body.removeEventListener('keydown', outer);
    });

    test('Escape in a field keeps focus there when Back is hidden; outside fields requests guarded close; neither bubbles', () => {
        const { host, requestClose } = mount();
        const outer = jest.fn();
        document.body.addEventListener('keydown', outer);
        const input = field(host, 'description');
        input.focus();
        keydown(input, 'Escape');
        expect(document.activeElement).toBe(input);
        expect(document.activeElement).not.toBe(host.querySelector('.sb-persona-entry'));
        expect(requestClose).not.toHaveBeenCalled();
        keydown(host.querySelector('.sb-persona-entry'), 'Escape');
        expect(requestClose).toHaveBeenCalledTimes(1);
        expect(outer).not.toHaveBeenCalled();
        document.body.removeEventListener('keydown', outer);
    });

    test('Escape in a field does what Back does where Back is drawn', () => {
        const { host, requestClose } = mount();
        const back = host.querySelector('.sb-persona-detail-back');
        back.getClientRects = () => [{ width: 36, height: 36 }];
        const input = field(host, 'description');
        input.focus();
        keydown(input, 'Escape');
        expect(requestClose).toHaveBeenCalledTimes(1);
    });

    test('destroy removes body-mounted surfaces, listeners and timers; optional backup remains', () => {
        const { host, controller } = mount();
        edit(host, 'description', 'Keep me');
        host.querySelector('.sb-persona-property-summary').click();
        host.querySelector('.sb-persona-lorebook-picker').click();
        controller.destroy({ keepDraft: true });
        expect(stored().snapshot.draft.description).toBe('Keep me');
        expect(host.children).toHaveLength(0);
        expect(document.querySelector('.sb-persona-properties-dialog')).toBeNull();
        expect(document.querySelector('.sb-dialog-host')).toBeNull();
        expect(pickerClose).toHaveBeenCalled();
        expect(controller.focusTarget()).toBeNull();
    });
});
