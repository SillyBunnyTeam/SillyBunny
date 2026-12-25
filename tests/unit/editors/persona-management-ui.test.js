/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { importTabsModule } from '../../support/util/tabs-harness.js';
import { createDeferredModule, createLazyController, createLoadGate, importOrReport } from '../../../public/scripts/deferred-module.js';
import { stylesheetHref } from '../../support/util/stylesheet-keys.js';

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function waitForPicker(tabsLoaded) {
    // The first tap loads the picker module, which takes more than a few timer ticks.
    for (let tick = 0; tick < 50 && !document.getElementById('sb-persona-picker'); tick++) {
        await tabsLoaded.flush(1);
    }
    return document.getElementById('sb-persona-picker');
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const indexHtml = readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const personaDrawer = indexHtml.split('<div id="persona-management-button"')[1].split('<div id="rightNavHolder"')[0];

// Upstream c0a417b24's complete drawer ID set, retained as hidden transports.
const upstreamDrawerIds = [
    'PersonaManagement', 'personas_backup', 'personas_restore', 'personas_restore_input',
    'persona-management-block', 'create_dummy_persona', 'persona_search_bar', 'persona_sort_order',
    'persona_pagination_container', 'persona_grid_toggle', 'user_avatar_block', 'form_upload_avatar',
    'avatar_upload_file', 'avatar_upload_overwrite', 'persona_controls', 'your_name',
    'persona_rename_button', 'sync_name_button', 'persona_lore_button', 'persona_set_image_button',
    'persona_duplicate_button', 'persona_delete_button', 'persona-management-dropdown', 'persona_lorebook_link',
    'persona_description', 'persona_description_token_count', 'persona_description_position',
    'persona_depth_position_settings', 'persona_depth_value', 'persona_depth_role', 'persona_connections_buttons',
    'lock_persona_default', 'lock_persona_to_char', 'lock_user_name', 'persona_connections_info_block',
    'persona_connections_list', 'persona_show_notifications', 'persona_allow_multi_connections', 'persona_auto_lock',
];

let loaded = null;

afterEach(() => {
    jest.useRealTimers();
    loaded?.cleanup();
    loaded = null;
    jest.restoreAllMocks();
});

describe('legacy persona layout retirement', () => {
    test('removes the SillyBunny layout stylesheet, keeps the entity-row stylesheet deferred, and retains upstream drawer IDs in HTML', () => {
        expect(existsSync(path.join(repoRoot, 'public', 'css', 'personas.css'))).toBe(false);
        expect(indexHtml).toMatch(new RegExp(`<link\\b[^>]*data-sb-deferred-style[^>]*data-sb-href="${escapeRegExp(stylesheetHref('css/sillybunny-entity-list.css'))}"`));
        expect(indexHtml).not.toMatch(/<link rel="stylesheet"[^>]*href="css\/sillybunny-entity-list\.css/);
        expect(indexHtml).not.toMatch(/id="persona_(?:workspace_|editor_(?:tab|panel)_|selected_|appendi(?:x|ces)_|effective_description_preview|to_character_button|management_list_scroller)/);
        expect(indexHtml).not.toMatch(/persona_quick_(?:rename|delete)/);

        const drawerIds = [...personaDrawer.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
        expect(drawerIds.sort()).toEqual([...upstreamDrawerIds].sort());
        expect(indexHtml).toContain('id="persona-management-button"');
        expect(indexHtml).toContain('id="user_avatar_template"');
        expect(indexHtml).toContain('id="sb_character_persona_panel"');
        expect(personaDrawer).toContain('user_stats_button');
        expect(personaDrawer).toMatch(/id="persona_description"[^>]*\bdata-macros\b/);
    });

    test('opening the Persona tab loads the shared entity-list sheet and never requests retired personas.css', async () => {
        const loadPersonaEditorStyles = jest.fn(async () => {});
        const mountPersonaEditor = jest.fn(() => ({ ready: Promise.resolve(), onReveal: jest.fn() }));
        loaded = await importTabsModule({
            mocks: {
                'scripts/sillybunny-persona-editor.js': {
                    loadPersonaEditorStyles,
                    mountPersonaEditor,
                    openPersonaEditor: jest.fn(async () => {}),
                },
            },
        });

        await loaded.shell.openTab('characters', 'persona');
        await loaded.flush();

        expect(loadPersonaEditorStyles).toHaveBeenCalled();
        const passedSheets = loadPersonaEditorStyles.mock.calls.flatMap(([sheets]) => sheets ?? []);
        expect(passedSheets).toContainEqual({
            href: stylesheetHref('css/sillybunny-entity-list.css'),
            id: 'deferred-entity-list-css',
        });
        expect(passedSheets.some(s => String(s.href).includes('css/personas.css') || s.id === 'deferred-personas-css')).toBe(false);
    });

    test('indexes personas from powerUserSettings data in global search rather than hidden transport DOM', async () => {
        loaded = await importTabsModule({
            power_user: {
                personas: { 'hero.png': 'Captain Starlight' },
                persona_descriptions: { 'hero.png': { title: 'Starship Captain' } },
                default_persona: 'hero.png',
            },
            extraDom: '<div id="hidden_dom_trap"><span class="persona_management_global_settings">Phantom Transport Persona</span></div>',
        });

        loaded.shell.openGlobalSearch({ focusInput: true });
        await loaded.flush();

        const input = /** @type {HTMLInputElement} */ (document.activeElement);
        expect(input).toBeInstanceOf(HTMLInputElement);
        input.value = 'Starlight';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 250));

        const resultsText = document.querySelector('.sb-search-results')?.textContent ?? '';
        expect(resultsText).toContain('Captain Starlight');

        input.value = 'Phantom Transport';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 250));
        expect(document.querySelector('.sb-search-results')?.textContent ?? '').not.toContain('Phantom Transport Persona');
    });

    test('switches personas via usePersona fallback and opens Scenario Notes via openPersonaEditor', async () => {
        const usePersona = jest.fn(async () => {});
        const openPersonaEditor = jest.fn(async () => {});
        loaded = await importTabsModule({
            power_user: {
                personas: {
                    'alice.png': 'Alice',
                    'bob.png': 'Bob',
                },
                persona_descriptions: {
                    'alice.png': { title: 'Default Hero' },
                    'bob.png': { title: 'Alternate Hero' },
                },
                default_persona: 'alice.png',
            },
            context: {
                userAvatar: 'alice.png',
            },
            mocks: {
                'scripts/personas.js': { usePersona },
                'scripts/sillybunny-persona-editor.js': {
                    mountPersonaEditor: jest.fn(() => ({ ready: Promise.resolve() })),
                    openPersonaEditor,
                },
            },
        });

        const bubble = document.getElementById('sb-persona-bubble');
        expect(bubble).not.toBeNull();
        bubble.click();
        const picker = await waitForPicker(loaded);
        expect(picker).not.toBeNull();

        const manageBtn = picker.querySelector('.sb-persona-picker-manage');
        expect(manageBtn).not.toBeNull();
        manageBtn.click();
        await loaded.flush();
        expect(openPersonaEditor).toHaveBeenCalledWith({ avatarId: 'alice.png', section: 'notes' });

        bubble.click();
        await loaded.flush();
        const bobOption = [...document.querySelectorAll('#sb-persona-picker .sb-persona-option')]
            .find(opt => opt.textContent.includes('Bob'));
        expect(bobOption).not.toBeNull();
        bobOption.click();
        await loaded.flush();

        expect(usePersona).toHaveBeenCalledWith('bob.png');
    });
});

describe('persona Scenario Notes in the bubble and the picker', () => {
    const notes = [
        { id: 'heist', name: 'Heist', description: 'Planning a job.' },
        { id: 'night', name: 'Night Shift', description: 'After hours.' },
    ];

    function personaOptions(overrides, extraMocks = {}) {
        return {
            power_user: {
                personas: { 'alice.png': 'Alice' },
                persona_descriptions: { 'alice.png': { title: 'Hero' } },
                default_persona: 'alice.png',
            },
            context: { userAvatar: 'alice.png' },
            mocks: {
                'scripts/personas.js': overrides,
                ...extraMocks,
            },
        };
    }

    test('the bubble title lists the notes that personas.js reports as active for the open scope', async () => {
        let activeIds = ['night'];
        const getPersonaActiveAppendixIds = jest.fn(() => activeIds);
        loaded = await importTabsModule(personaOptions({
            getPersonaAppendixList: jest.fn(() => notes),
            getPersonaActiveAppendixIds,
        }));
        await loaded.flush();

        const bubble = document.getElementById('sb-persona-bubble');
        expect(bubble.getAttribute('title')).toBe('Persona: Alice + Night Shift');
        expect(getPersonaActiveAppendixIds).toHaveBeenCalledWith('alice.png');

        // The open group or character changed, so personas.js reports another selection for the same persona.
        activeIds = ['heist', 'night'];
        await loaded.eventSource.emit(loaded.event_types.PERSONA_UPDATED, 'alice.png');
        await loaded.flush();
        expect(bubble.getAttribute('title')).toBe('Persona: Alice + Heist + Night Shift');

        activeIds = [];
        await loaded.eventSource.emit(loaded.event_types.PERSONA_UPDATED, 'alice.png');
        await loaded.flush();
        expect(bubble.getAttribute('title')).toBe('Persona: Alice');
    });

    test('ticking a note in the picker stores it through personas.js and updates the bubble', async () => {
        let activeIds = [];
        const setPersonaAppendicesActive = jest.fn(async (avatarId, ids) => {
            activeIds = ids;
            await loaded.eventSource.emit(loaded.event_types.PERSONA_UPDATED, avatarId);
        });
        loaded = await importTabsModule(personaOptions({
            getPersonaAppendixList: jest.fn(() => notes),
            getPersonaActiveAppendixIds: jest.fn(() => activeIds),
            setPersonaAppendicesActive,
        }));

        document.getElementById('sb-persona-bubble').click();
        await waitForPicker(loaded);

        const checkboxes = [...document.querySelectorAll('#sb-persona-picker .sb-persona-picker-appendix-toggle input')];
        expect(checkboxes.map(checkbox => checkbox.value)).toEqual(['heist', 'night']);
        checkboxes[1].checked = true;
        checkboxes[1].dispatchEvent(new Event('change', { bubbles: true }));
        await loaded.flush();

        expect(setPersonaAppendicesActive).toHaveBeenCalledWith('alice.png', ['night']);
        expect(document.getElementById('sb-persona-bubble').getAttribute('title')).toBe('Persona: Alice + Night Shift');
        const chips = [...document.querySelectorAll('#sb-persona-picker .sb-persona-appendix-chip')].map(chip => chip.textContent);
        expect(chips).toEqual(['+ Night Shift']);
    });
    test('the picker shows the notes that another persona selected as a plain list, and leaves its descriptor as it is', async () => {
        const descriptions = {
            'alice.png': { title: 'Hero' },
            'carol.png': { title: 'Third', appendices: [{ id: 'legacy', name: 'Legacy Note', description: 'Old.' }], activeAppendices: ['legacy'] },
        };
        const before = structuredClone(descriptions);
        loaded = await importTabsModule({
            power_user: {
                personas: { 'alice.png': 'Alice', 'carol.png': 'Carol' },
                persona_descriptions: descriptions,
                default_persona: 'alice.png',
            },
            context: { userAvatar: 'alice.png' },
            mocks: { 'scripts/personas.js': { getPersonaAppendixList: jest.fn(() => []), getPersonaActiveAppendixIds: jest.fn(() => []) } },
        });

        document.getElementById('sb-persona-bubble').click();
        await waitForPicker(loaded);

        const options = [...document.querySelectorAll('#sb-persona-picker .sb-persona-option')];
        expect([...options[1].querySelectorAll('.sb-persona-appendix-chip')].map(chip => chip.textContent.replace(/\s+/g, ' '))).toEqual(['+ Legacy Note']);
        expect(descriptions).toEqual(before);
    });
    test('listing the personas in the picker leaves the descriptors of the other personas as they are', async () => {
        const descriptions = {
            'alice.png': { title: 'Hero' },
            // A note without an id, padded or null selection entries, and no `appendices` key on the next persona: the normaliser of personas.js would rewrite all of them.
            'bob.png': { title: 'Alternate', appendices: [{ name: ' Heist ', description: 'Planning a job.', extra: true }], activeAppendices: { __default__: [null, ' appendix-0 '] } },
            'carol.png': { title: 'Third', activeAppendices: ['legacy'] },
        };
        const before = structuredClone(descriptions);
        const getPersonaAppendixList = jest.fn(() => []);
        const getPersonaActiveAppendixIds = jest.fn(() => []);
        loaded = await importTabsModule({
            power_user: {
                personas: { 'alice.png': 'Alice', 'bob.png': 'Bob', 'carol.png': 'Carol' },
                persona_descriptions: descriptions,
                default_persona: 'alice.png',
            },
            context: { userAvatar: 'alice.png' },
            mocks: { 'scripts/personas.js': { getPersonaAppendixList, getPersonaActiveAppendixIds } },
        });

        document.getElementById('sb-persona-bubble').click();
        await waitForPicker(loaded);

        const options = [...document.querySelectorAll('#sb-persona-picker .sb-persona-option')];
        expect(options.map(option => option.querySelector('.sb-persona-option-name').textContent)).toEqual(['Alice', 'Bob', 'Carol']);
        expect(descriptions).toEqual(before);
        expect(getPersonaAppendixList.mock.calls.map(([avatarId]) => avatarId)).not.toContain('bob.png');
        expect(getPersonaAppendixList.mock.calls.map(([avatarId]) => avatarId)).not.toContain('carol.png');
        expect([...options[1].querySelectorAll('.sb-persona-appendix-chip')].map(chip => chip.textContent.replace(/\s+/g, ' '))).toEqual(['+ Heist']);
        expect(options[2].querySelector('.sb-persona-appendix-chip')).toBeNull();
    });

    test('shows the same first-description-line subtitle as the persona list', async () => {
        loaded = await importTabsModule({
            power_user: {
                personas: { 'alice.png': 'Ikari', 'bob.png': 'Ikari' },
                persona_descriptions: { 'alice.png': { description: 'Navigator\nOther details' }, 'bob.png': { title: 'Pilot', description: 'Longer text' } },
                default_persona: 'alice.png',
            },
            context: { userAvatar: 'alice.png' },
            mocks: { 'scripts/personas.js': { getPersonaAppendixList: jest.fn(() => []), getPersonaActiveAppendixIds: jest.fn(() => []) } },
        });
        document.getElementById('sb-persona-bubble').click();
        await waitForPicker(loaded);
        const options = [...document.querySelectorAll('#sb-persona-picker .sb-persona-option')];
        expect(options.map(option => [option.querySelector('.sb-persona-option-name').textContent, option.querySelector('.sb-persona-option-description')?.textContent])).toEqual([
            ['Ikari', 'Navigator'], ['Ikari', 'Pilot'],
        ]);
    });

    function createDeferredPickerMock() {
        const loads = [];
        return {
            loads,
            mock: {
                createDeferredModule,
                createLoadGate,
                importOrReport,
                createLazyController(url, create, importModule) {
                    if (!String(url).includes('persona-picker.js')) {
                        return createLazyController(url, create, importModule);
                    }
                    return createLazyController(url, create, specifier => new Promise((resolve, reject) => {
                        loads.push({
                            specifier,
                            resolveReal: () => import('../../../public/scripts/sillybunny-tabs/persona-picker.js').then(resolve, reject),
                            reject,
                        });
                    }));
                },
            },
        };
    }

    test.each([
        ['Escape', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))],
        ['opening Settings', tabsLoaded => tabsLoaded.shell.openTab('right', 'extensions')],
        ['hiding the bottom chat bar', () => {
            const hideButton = document.querySelector('#sb-bottom-chat-bar button[title="Hide Bottom Chat Bar"]');
            expect(hideButton).not.toBeNull();
            hideButton.click();
        }],
    ])('cancels a pending lazy persona picker open on %s while the module is loading', async (_label, cancelAction) => {
        const deferred = createDeferredPickerMock();
        loaded = await importTabsModule(personaOptions(
            {
                getPersonaAppendixList: jest.fn(() => []),
                getPersonaActiveAppendixIds: jest.fn(() => []),
                setPersonaAppendicesActive: jest.fn(async () => {}),
            },
            { 'scripts/deferred-module.js': deferred.mock },
        ));

        document.getElementById('sb-persona-bubble').click();
        await Promise.resolve();
        expect(deferred.loads).toHaveLength(1);

        cancelAction(loaded);
        await deferred.loads[0].resolveReal();
        await loaded.flush();

        expect(document.getElementById('sb-persona-picker')).toBeNull();
    });

    test('tapping the persona bubble twice while the picker module is loading still opens the picker once', async () => {
        const deferred = createDeferredPickerMock();
        loaded = await importTabsModule(personaOptions(
            {
                getPersonaAppendixList: jest.fn(() => []),
                getPersonaActiveAppendixIds: jest.fn(() => []),
                setPersonaAppendicesActive: jest.fn(async () => {}),
            },
            { 'scripts/deferred-module.js': deferred.mock },
        ));

        const bubble = document.getElementById('sb-persona-bubble');
        bubble.click();
        await Promise.resolve();
        bubble.click();
        expect(deferred.loads).toHaveLength(1);

        await deferred.loads[0].resolveReal();
        await loaded.flush();

        expect(document.querySelectorAll('#sb-persona-picker')).toHaveLength(1);
    });

    test('reports a failed persona picker module load and lets the next click retry cleanly', async () => {
        const deferred = createDeferredPickerMock();
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        loaded = await importTabsModule(personaOptions(
            {
                getPersonaAppendixList: jest.fn(() => []),
                getPersonaActiveAppendixIds: jest.fn(() => []),
                setPersonaAppendicesActive: jest.fn(async () => {}),
            },
            { 'scripts/deferred-module.js': deferred.mock },
        ));

        const bubble = document.getElementById('sb-persona-bubble');
        bubble.click();
        await Promise.resolve();
        expect(deferred.loads).toHaveLength(1);
        deferred.loads[0].reject(new Error('network offline'));
        await loaded.flush();

        expect(document.getElementById('sb-persona-picker')).toBeNull();
        expect(window.toastr.error).toHaveBeenCalledWith('network offline', undefined, { preventDuplicates: true });
        expect(errorSpy).toHaveBeenCalled();

        bubble.click();
        await Promise.resolve();
        expect(deferred.loads).toHaveLength(2);
        await deferred.loads[1].resolveReal();
        await loaded.flush();

        expect(document.getElementById('sb-persona-picker')).not.toBeNull();
    });

    test('reverts a Scenario Note checkbox to the stored active state and reports an error when saving fails', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const setPersonaAppendicesActive = jest.fn(async () => {
            throw new Error('save rejected');
        });
        loaded = await importTabsModule(personaOptions(
            {
                getPersonaAppendixList: jest.fn(() => notes),
                getPersonaActiveAppendixIds: jest.fn(() => ['heist']),
                setPersonaAppendicesActive,
            },
            { 'scripts/deferred-module.js': { createDeferredModule, createLoadGate, createLazyController, importOrReport } },
        ));

        document.getElementById('sb-persona-bubble').click();
        await waitForPicker(loaded);

        const checkboxes = [...document.querySelectorAll('#sb-persona-picker .sb-persona-picker-appendix-toggle input')];
        expect(checkboxes[0].checked).toBe(true);
        expect(checkboxes[1].checked).toBe(false);

        checkboxes[1].checked = true;
        checkboxes[1].dispatchEvent(new Event('change', { bubbles: true }));
        await loaded.flush();

        expect(setPersonaAppendicesActive).toHaveBeenCalledWith('alice.png', ['heist', 'night']);
        expect(checkboxes[1].checked).toBe(false);
        expect(window.toastr.error).toHaveBeenCalledWith('save rejected');
        expect(errorSpy).toHaveBeenCalled();
    });

    test('reports an error when opening the Scenario Notes manager fails', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const openPersonaEditor = jest.fn(async () => {
            throw new Error('editor unavailable');
        });
        loaded = await importTabsModule(personaOptions(
            {
                getPersonaAppendixList: jest.fn(() => notes),
                getPersonaActiveAppendixIds: jest.fn(() => []),
                setPersonaAppendicesActive: jest.fn(async () => {}),
            },
            {
                'scripts/deferred-module.js': { createDeferredModule, createLoadGate, createLazyController, importOrReport },
                'scripts/sillybunny-persona-editor.js': {
                    loadPersonaEditorStyles: jest.fn(async () => {}),
                    mountPersonaEditor: jest.fn(() => ({ ready: Promise.resolve(), onReveal: jest.fn() })),
                    openPersonaEditor,
                },
            },
        ));

        document.getElementById('sb-persona-bubble').click();
        await waitForPicker(loaded);

        const manageButton = document.querySelector('#sb-persona-picker .sb-persona-picker-manage');
        expect(manageButton).not.toBeNull();
        manageButton.click();
        await loaded.flush();

        expect(openPersonaEditor).toHaveBeenCalledWith({ avatarId: 'alice.png', section: 'notes' });
        expect(document.getElementById('sb-persona-picker')).toBeNull();
        expect(window.toastr.error).toHaveBeenCalledWith('editor unavailable');
        expect(errorSpy).toHaveBeenCalled();
    });

    test('repeatedly opening and closing the persona picker does not accumulate document keydown listeners', async () => {
        loaded = await importTabsModule(personaOptions(
            {
                getPersonaAppendixList: jest.fn(() => []),
                getPersonaActiveAppendixIds: jest.fn(() => []),
                setPersonaAppendicesActive: jest.fn(async () => {}),
            },
            { 'scripts/deferred-module.js': { createDeferredModule, createLoadGate, createLazyController, importOrReport } },
        ));
        const addSpy = jest.spyOn(document, 'addEventListener');
        const removeSpy = jest.spyOn(document, 'removeEventListener');
        const bubble = document.getElementById('sb-persona-bubble');

        bubble.click();
        await waitForPicker(loaded);
        bubble.click();
        bubble.click();
        await waitForPicker(loaded);
        bubble.click();

        const addedKeydowns = addSpy.mock.calls.filter(([type, , capture]) => type === 'keydown' && capture === true);
        const removedKeydowns = removeSpy.mock.calls.filter(([type, , capture]) => type === 'keydown' && capture === true);
        expect(addedKeydowns.length).toBeGreaterThan(0);
        expect(removedKeydowns.length).toBe(addedKeydowns.length);
    });
});
