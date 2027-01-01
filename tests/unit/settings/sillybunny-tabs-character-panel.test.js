/**
 * @jest-environment jsdom
 */

import { createI18nMock } from '../../support/util/i18n-mock.js';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const mockFlushCharacterSaveDebounced = jest.fn(async () => {});
const mockGetOneCharacter = jest.fn(async () => {});
const mockSetMenuType = jest.fn();
const mockSwitchCharacterListView = jest.fn(async () => {});
const mockRevealActiveEntity = jest.fn(async () => {});
const mockMountCharacterList = jest.fn(() => ({ revealActiveEntity: mockRevealActiveEntity }));
const mockMountPersonaList = jest.fn();
const mockMountPersonaEditor = jest.fn();
const mockLoadCharacterImportStyles = jest.fn(async () => {});
const mockMountCharacterImport = jest.fn();
const mockMountWorldInfoEditor = jest.fn();

await jest.unstable_mockModule('../../../public/script.js', () => ({
    flushCharacterSaveDebounced: mockFlushCharacterSaveDebounced,
    getOneCharacter: mockGetOneCharacter,
    setMenuType: mockSetMenuType,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-character-list-state.js', () => ({
    switchCharacterListView: mockSwitchCharacterListView,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-character-list.js', () => ({
    mountCharacterList: mockMountCharacterList,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-persona-list.js', () => ({
    mountPersonaList: mockMountPersonaList,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-persona-editor.js', () => ({
    mountPersonaEditor: mockMountPersonaEditor,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-character-import.js', () => ({
    loadCharacterImportStyles: mockLoadCharacterImportStyles,
    mountCharacterImport: mockMountCharacterImport,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-world-info-editor.js', () => ({
    mountWorldInfoEditor: mockMountWorldInfoEditor,
}));
await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
await jest.unstable_mockModule('../../../public/scripts/sillybunny-editor/status-page.js', () => ({
    createStatusPage: jest.fn(({ state, title, actions = [] }) => {
        const element = document.createElement('div');
        element.className = 'sb-status-page';
        element.dataset.state = state;
        element.textContent = title ?? '';
        for (const action of actions) {
            const btn = document.createElement('button');
            if (action.id) btn.id = action.id;
            btn.addEventListener('click', () => action.onActivate?.());
            element.append(btn);
        }
        return {
            element,
            release: jest.fn(),
            update: jest.fn(next => {
                if (next.state) element.dataset.state = next.state;
                if (next.title) element.textContent = next.title;
            }),
        };
    }),
}));

const { createCharacterPanelController } = await import('../../../public/scripts/sillybunny-tabs/character-panel.js');

function createHarness(contextOverrides = {}) {
    document.body.innerHTML = `
        <div id="right-nav-panel">
            <button data-sb-character-tab="world-info"></button>
            <div id="rm_PinAndTabs"></div>
            <div id="result_info"></div>
            <div id="rm_characters_block">
                <button id="rm_button_create"></button>
                <button id="rm_button_group_chats"></button>
                <button id="bulkEditButton"></button>
                <button id="bulkSelectAllButton"></button>
                <button id="bulkDeleteButton"></button>
                <ul>
                    <li><button id="character_context_menu_favorite"></button></li>
                    <li><button id="character_context_menu_duplicate"></button></li>
                    <li><button id="character_context_menu_persona"></button></li>
                </ul>
            </div>
            <div id="rm_ch_create_block"></div>
            <div id="rm_group_chats_block"></div>
            <button id="rm_button_selected_ch"></button>
            <div id="sb_character_editor_empty" hidden></div>
            <div id="sb_character_persona_panel" hidden><div id="PersonaManagement"></div></div>
            <div id="sb_character_persona_editor_panel" hidden></div>
            <div id="sb_character_import_panel" hidden></div>
            <div id="sb_character_world_info_panel" hidden><div id="WorldInfo"></div></div>
        </div>
        <div class="sb-creator-notes-preview__body"><div id="creator_notes_spoiler">Notes</div></div>
    `;

    const panel = document.getElementById('right-nav-panel');
    const context = {
        characterId: 0,
        characters: [{ avatar: 'alice.png' }],
        groupId: null,
        POPUP_TYPE: { TEXT: 'text' },
        callGenericPopup: jest.fn(async () => {}),
        ...contextOverrides,
    };

    const deps = {
        getCharacterPanel: () => panel,
        getSillyTavernContext: () => context,
        getPanelStylesheets: () => [{ href: 'css/test.css', id: 'test-css' }],
        loadPanelStylesheets: jest.fn(async () => []),
        getCloseGen: () => 2,
        isMobileViewport: () => false,
        setLastTab: jest.fn(),
        setCharacterPanelMenuType: jest.fn((el, type) => { if (el) el.dataset.menuType = type; }),
        ensureCharacterPersonaPanel: () => document.getElementById('sb_character_persona_panel'),
        ensureCharacterPersonaEditorPanel: () => document.getElementById('sb_character_persona_editor_panel'),
        ensureCharacterWorldInfoPanel: () => document.getElementById('sb_character_world_info_panel'),
        preloadPanelStylesheets: jest.fn(),
        startCharacterListStyles: jest.fn(),
        applyMobileSurfaceExclusivity: jest.fn(),
        resolveExclusiveCharacterPanelOpen: jest.fn(() => ({})),
        syncDrawerIconState: jest.fn(),
        syncCharacterShellTabs: jest.fn(),
        syncCharacterTitlebarVisibility: jest.fn(),
        onRevealPromise: jest.fn(),
        onListViewPromise: jest.fn(),
    };

    const controller = createCharacterPanelController(deps);
    return { controller, panel, context, deps };
}

describe('sillybunny-tabs/character-panel', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        mockFlushCharacterSaveDebounced.mockReset().mockResolvedValue(undefined);
        mockGetOneCharacter.mockReset().mockResolvedValue(undefined);
        mockSetMenuType.mockReset();
        mockSwitchCharacterListView.mockReset().mockResolvedValue(undefined);
        mockRevealActiveEntity.mockReset().mockResolvedValue(undefined);
        mockMountCharacterList.mockClear();
        mockMountPersonaList.mockReset();
        mockMountPersonaEditor.mockReset();
        mockLoadCharacterImportStyles.mockReset().mockResolvedValue(undefined);
        mockMountCharacterImport.mockReset();
        mockMountWorldInfoEditor.mockReset();
        window.SillyBunnyAssets = { loadStylesheetAsync: jest.fn(async () => {}) };
    });

    afterEach(() => {
        delete window.SillyBunnyAssets;
        jest.restoreAllMocks();
    });

    test('switches between characters and groups list views and syncs toolbar controls', async () => {
        const { controller, deps } = createHarness();

        expect(await controller.showCharacterListView('groups')).toBe(true);
        expect(mockSetMenuType).toHaveBeenCalledWith('characters');
        expect(mockSwitchCharacterListView).toHaveBeenCalledWith('groups', { render: false });
        expect(document.getElementById('rm_button_create').hidden).toBe(true);
        expect(document.getElementById('rm_button_group_chats').hidden).toBe(false);
        expect(document.getElementById('character_context_menu_favorite').closest('li').hidden).toBe(true);
        expect(document.getElementById('rm_characters_block').classList.contains('sb-active-right-menu')).toBe(true);
        expect(deps.syncCharacterShellTabs).toHaveBeenCalledWith('groups');
        expect(mockRevealActiveEntity).toHaveBeenCalledTimes(1);
    });

    test('opens character editor when active character exists and falls back to empty state when absent', async () => {
        const { controller } = createHarness();
        const selectedClicks = [];
        document.getElementById('rm_button_selected_ch').addEventListener('click', () => selectedClicks.push(true));

        expect(await controller.openCharacterEditorTab()).toBe(true);
        expect(mockFlushCharacterSaveDebounced).toHaveBeenCalledTimes(1);
        expect(mockGetOneCharacter).toHaveBeenCalledWith('alice.png');
        expect(selectedClicks).toHaveLength(1);

        const emptyHarness = createHarness({ characterId: undefined, characters: [] });
        expect(await emptyHarness.controller.openCharacterEditorTab()).toBe(false);
        const emptyPage = document.getElementById('sb_character_editor_empty');
        expect(emptyPage.classList.contains('sb-status-page')).toBe(true);
        expect(emptyPage.hidden).toBe(false);
    });

    test('reveals persona, import, and world-info panels and preserves world-info layout on close', async () => {
        const personaCtrl = { ready: Promise.resolve(), onReveal: jest.fn() };
        const personaEditorCtrl = { open: jest.fn() };
        const importCtrl = { ready: Promise.resolve(), onReveal: jest.fn() };
        const wiCtrl = { ready: Promise.resolve(), onReveal: jest.fn() };
        mockMountPersonaList.mockReturnValue(personaCtrl);
        mockMountPersonaEditor.mockReturnValue(personaEditorCtrl);
        mockMountCharacterImport.mockReturnValue(importCtrl);
        mockMountWorldInfoEditor.mockReturnValue(wiCtrl);

        const { controller, deps, panel } = createHarness();

        expect(await controller.openCharacterPersonaTab()).toBe(personaCtrl);
        expect(document.getElementById('sb_character_persona_panel').hidden).toBe(false);
        expect(deps.loadPanelStylesheets).toHaveBeenLastCalledWith('characters:persona');

        expect(await controller.openCharacterPersonaEditorTab()).toBe(personaEditorCtrl);
        expect(document.getElementById('sb_character_persona_editor_panel').hidden).toBe(false);
        expect(document.getElementById('sb_character_persona_panel').hidden).toBe(true);
        expect(deps.loadPanelStylesheets).toHaveBeenLastCalledWith('characters:persona-editor');
        expect(panel.dataset.menuType).toBe('persona_edit');
        expect([deps.setLastTab, deps.syncCharacterShellTabs].map(mock => mock.mock.lastCall)).toEqual([['editor'], ['editor']]);

        expect(await controller.openCharacterImportTab()).toBe(importCtrl);
        expect(document.getElementById('sb_character_import_panel').hidden).toBe(false);
        expect(document.getElementById('sb_character_persona_editor_panel').hidden).toBe(true);

        controller.preserveCharacterImportTab();
        expect(document.getElementById('sb_character_import_panel').hidden).toBe(false);

        expect(await controller.openCharacterWorldInfoTab()).toBe(wiCtrl);
        const wiHost = document.getElementById('sb_character_world_info_panel');
        expect(wiHost.hidden).toBe(false);

        controller.hidePanelsOnClose();
        expect(wiHost.hidden).toBe(false);
        expect(wiHost.getAttribute('aria-hidden')).toBe('true');
    });

    test('a page whose menu type another part of the app set is shown, and every other page is hidden', async () => {
        mockMountPersonaList.mockReturnValue({ ready: Promise.resolve() });
        mockMountPersonaEditor.mockReturnValue({});
        const { controller, deps } = createHarness();
        const shown = () => ['persona_panel', 'persona_editor_panel', 'import_panel', 'world_info_panel'].filter(id => !document.getElementById(`sb_character_${id}`).hidden);

        controller.syncForMenuType('persona_edit');
        await deps.onRevealPromise.mock.lastCall[0];
        expect(shown()).toEqual(['persona_editor_panel']);
        controller.syncForMenuType('persona');
        await deps.onRevealPromise.mock.lastCall[0];
        expect(shown()).toEqual(['persona_panel']);
        controller.syncForMenuType('character_edit');
        expect(shown()).toEqual([]);
    });

    test('moves creator notes spoiler into fullscreen Window and restores it after popup closes', async () => {
        const { controller, context } = createHarness();
        const spoiler = document.getElementById('creator_notes_spoiler');
        let seenInsidePopup = false;

        context.callGenericPopup.mockImplementationOnce(async wrapper => {
            seenInsidePopup = wrapper.contains(spoiler) && wrapper.classList.contains('sb-document');
        });

        await controller.openCreatorNotesFullscreen();
        expect(seenInsidePopup).toBe(true);
        expect(document.querySelector('.sb-creator-notes-preview__body').contains(spoiler)).toBe(true);
    });
});
