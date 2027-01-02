/** @jest-environment jsdom */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { importTabsModule } from '../../support/util/tabs-harness.js';
import { createDeferredModule, createLazyController, createLoadGate, importOrReport, reportImportFailure } from '../../../public/scripts/deferred-module.js';
import { stylesheetHref } from '../../support/util/stylesheet-keys.js';

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

    test('opening the Personas tab loads the shared list sheets and never requests retired personas.css', async () => {
        const mountPersonaList = jest.fn(() => ({ ready: Promise.resolve(), onReveal: jest.fn() }));
        loaded = await importTabsModule({ mocks: { 'scripts/sillybunny-persona-list.js': { mountPersonaList } } });
        loaded.assets.loadStylesheetAsync = jest.fn(async () => {});

        await loaded.shell.openTab('characters', 'persona');
        await loaded.flush();

        const sheets = loaded.assets.loadStylesheetAsync.mock.calls.map(([href, { id }]) => [href, id]);
        expect(sheets).toContainEqual([stylesheetHref('css/sillybunny-entity-list.css'), 'deferred-entity-list-css']);
        expect(sheets).toContainEqual([stylesheetHref('css/sillybunny-character-list.css'), 'deferred-character-list-css']);
        expect(sheets.some(([href, id]) => String(href).includes('css/personas.css') || id === 'deferred-personas-css')).toBe(false);
        expect(mountPersonaList).toHaveBeenCalledWith(document.getElementById('PersonaManagement'));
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
});

describe('the persona bubble', () => {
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

    /** The quick switcher as the shell sees it, behind a load that the test ends. */
    function createSwitcherMock() {
        let open = false;
        const loads = [];
        const switcher = {
            isSwitcherOpen: () => open,
            openModeSwitcher: jest.fn(async () => { open = true; }),
            closeSwitcher: jest.fn(() => { open = false; }),
        };
        return {
            loads,
            switcher,
            mock: {
                createDeferredModule,
                createLoadGate,
                importOrReport,
                reportImportFailure,
                createLazyController(url, create, importModule) {
                    if (!String(url).includes('sillybunny-switcher')) return createLazyController(url, create, importModule);
                    return createLazyController(url, create, () => new Promise((resolve, reject) => {
                        loads.push({ finish: () => resolve(switcher), reject });
                    }));
                },
            },
        };
    }

    const click = () => document.getElementById('sb-persona-bubble').click();
    const pressSwitcherKey = (target = document, init = {}) => {
        const event = new KeyboardEvent('keydown', { key: 'j', ctrlKey: true, bubbles: true, cancelable: true, ...init });
        target.dispatchEvent(event);
        return event;
    };

    test('opens the quick switcher, and closes it on the next click', async () => {
        const { mock, loads, switcher } = createSwitcherMock();
        loaded = await importTabsModule(personaOptions({}, { 'scripts/deferred-module.js': mock }));
        click();
        await Promise.resolve();
        loads[0].finish();
        await loaded.flush();
        expect(switcher.openModeSwitcher).toHaveBeenCalledTimes(1);
        expect(switcher.openModeSwitcher.mock.calls[0][0].returnFocusTo).toBeNull();
        click();
        expect(switcher.closeSwitcher).toHaveBeenCalledTimes(1);
        expect(loads).toHaveLength(1);
    });

    test('Ctrl+J opens it from the message box, which gets the focus back, and the browser does not act on the key', async () => {
        const { mock, loads, switcher } = createSwitcherMock();
        loaded = await importTabsModule({ ...personaOptions({}, { 'scripts/deferred-module.js': mock }), extraDom: '<textarea id="draft"></textarea>' });
        const draft = document.getElementById('draft');
        draft.focus();
        expect(pressSwitcherKey(draft).defaultPrevented).toBe(true);
        await Promise.resolve();
        loads[0].finish();
        await loaded.flush();
        expect(switcher.openModeSwitcher.mock.calls[0][0].returnFocusTo).toBe(draft);
        pressSwitcherKey(draft);
        expect(switcher.closeSwitcher).toHaveBeenCalledTimes(1);
    });

    test('leaves Ctrl+Shift+J and Ctrl+Alt+J to the browser', async () => {
        const { mock, loads } = createSwitcherMock();
        loaded = await importTabsModule(personaOptions({}, { 'scripts/deferred-module.js': mock }));
        expect(pressSwitcherKey(document, { shiftKey: true }).defaultPrevented).toBe(false);
        expect(pressSwitcherKey(document, { altKey: true }).defaultPrevented).toBe(false);
        expect(loads).toHaveLength(0);
    });

    test.each([
        ['Escape', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))],
        ['a press elsewhere', () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))],
        ['opening Settings', tabsLoaded => tabsLoaded.shell.openTab('right', 'extensions')],
        ['hiding the bottom chat bar', () => {
            const hideButton = document.querySelector('#sb-bottom-chat-bar button[title="Hide Bottom Chat Bar"]');
            expect(hideButton).not.toBeNull();
            hideButton.click();
        }],
    ])('%s gives up on a switcher that is still loading', async (_label, cancelAction) => {
        const { mock, loads, switcher } = createSwitcherMock();
        loaded = await importTabsModule(personaOptions({}, { 'scripts/deferred-module.js': mock }));
        click();
        await Promise.resolve();
        expect(loads).toHaveLength(1);
        cancelAction(loaded);
        loads[0].finish();
        await loaded.flush();
        expect(switcher.openModeSwitcher).not.toHaveBeenCalled();
    });

    test('two clicks while the switcher loads open it once', async () => {
        const { mock, loads, switcher } = createSwitcherMock();
        loaded = await importTabsModule(personaOptions({}, { 'scripts/deferred-module.js': mock }));
        click();
        await Promise.resolve();
        click();
        expect(loads).toHaveLength(1);
        loads[0].finish();
        await loaded.flush();
        expect(switcher.openModeSwitcher).toHaveBeenCalledTimes(1);
    });

    test('reports a switcher that did not load, and the next click tries again', async () => {
        const { mock, loads, switcher } = createSwitcherMock();
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        loaded = await importTabsModule(personaOptions({}, { 'scripts/deferred-module.js': mock }));
        click();
        await Promise.resolve();
        loads[0].reject(new Error('network offline'));
        await loaded.flush();
        expect(window.toastr.error).toHaveBeenCalledWith('Check the server connection, then reload the page', 'A part of SillyBunny could not be loaded', { preventDuplicates: true });
        expect(errorSpy).toHaveBeenCalled();
        click();
        await Promise.resolve();
        expect(loads).toHaveLength(2);
        loads[1].finish();
        await loaded.flush();
        expect(switcher.openModeSwitcher).toHaveBeenCalledTimes(1);
    });
});
