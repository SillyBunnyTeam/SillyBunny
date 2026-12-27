import { t } from '../i18n.js';
import { createStatusPage } from '../sillybunny-editor/status-page.js';
import { flushCharacterSaveDebounced, getOneCharacter } from '../../script.js';

export function createCharacterPanelController({
    getCharacterPanel,
    getSillyTavernContext,
    getPanelStylesheets,
    loadPanelStylesheets,
    getCloseGen,
    isMobileViewport,
    setLastTab,
    setCharacterPanelMenuType,
    ensureCharacterPersonaPanel,
    ensureCharacterPersonaEditorPanel,
    ensureCharacterWorldInfoPanel,
    preloadPanelStylesheets,
    startCharacterListStyles,
    applyMobileSurfaceExclusivity,
    resolveExclusiveCharacterPanelOpen,
    syncDrawerIconState,
    syncCharacterShellTabs,
    syncCharacterTitlebarVisibility,
    onRevealPromise,
    onListViewPromise,
}) {
    let characterListViewRevision = 0;
    let personaListMountPromise = null;
    let personaEditorMountPromise = null;
    let characterListMountPromise = null;
    let characterImportMountPromise = null;
    let worldInfoEditorMountPromise = null;
    const deferredCharacterPanels = new WeakMap();

    function hasActiveCharacterChat(context = getSillyTavernContext()) {
        if (context?.groupId) {
            return true;
        }

        return Boolean(
            context
            && context.characterId !== undefined
            && context.characterId !== null
            && context.characters?.[context.characterId],
        );
    }

    async function setCharacterListEntityView(view) {
        const [state, script] = await Promise.all([
            import('../sillybunny-character-list-state.js'),
            import('../../script.js'),
        ]);
        // SillyBunny: replace Back's upstream menu state without its extra render.
        script.setMenuType('characters');
        await state.switchCharacterListView(view, { render: false });
    }

    function syncCharacterListControls(view) {
        const normalizedView = view === 'groups' ? 'groups' : 'characters';
        const createCharacterButton = document.getElementById('rm_button_create');
        const createGroupButton = document.getElementById('rm_button_group_chats');
        const bulkEditButton = document.getElementById('bulkEditButton');
        const bulkSelectAllButton = document.getElementById('bulkSelectAllButton');
        const bulkDeleteButton = document.getElementById('bulkDeleteButton');

        if (createCharacterButton instanceof HTMLElement) {
            createCharacterButton.hidden = normalizedView === 'groups';
        }

        if (createGroupButton instanceof HTMLElement) {
            createGroupButton.hidden = normalizedView !== 'groups';
        }

        for (const button of [bulkEditButton, bulkSelectAllButton, bulkDeleteButton]) {
            if (button instanceof HTMLElement) {
                button.hidden = false;
            }
        }

        for (const actionId of ['character_context_menu_favorite', 'character_context_menu_duplicate', 'character_context_menu_persona']) {
            const action = document.getElementById(actionId)?.closest('li');
            if (action instanceof HTMLElement) {
                action.hidden = normalizedView === 'groups';
            }
        }

        if (bulkEditButton instanceof HTMLElement) {
            bulkEditButton.title = normalizedView === 'groups'
                ? 'Bulk Actions for Group Chats'
                : 'Bulk edit characters\n\nClick to toggle characters\nShift + Click to select/deselect a range of characters\nRight-click for actions';
        }
    }

    function bumpListViewRevision() {
        characterListViewRevision++;
    }

    function getCharacterListNavigationGeneration() {
        // SillyBunny: authoritative page and character-tab revisions exclude close-animation cleanup.
        return `${getCloseGen()}:${characterListViewRevision}`;
    }

    async function mountCharacterListController() {
        if (!characterListMountPromise) startCharacterListStyles();
        characterListMountPromise ??= import('../sillybunny-character-list.js')
            .then(module => module.mountCharacterList(undefined, { render: false, getNavigationGeneration: getCharacterListNavigationGeneration }))
            .catch(error => {
                characterListMountPromise = null;
                console.warn('[SillyBunny] Could not mount the character list.', error);
                throw error;
            });
        return characterListMountPromise;
    }

    function dismissCharacterPanelStatus(state) {
        state.status?.release();
        state.status?.element.remove();
        state.status = null;
    }

    function hideDeferredCharacterPanel(host, content = host, { preserveLayout = false } = {}) {
        if (!(host instanceof HTMLElement)) return;
        const state = deferredCharacterPanels.get(host);
        if (state) {
            state.requested = false;
            state.revision++;
            dismissCharacterPanelStatus(state);
        }
        if (!preserveLayout) host.hidden = true;
        host.setAttribute('aria-hidden', 'true');
        content?.setAttribute('aria-hidden', 'true');
    }

    // A whole string for each panel, never one built from parts, so a translation keeps its word order.
    function getDeferredPanelLoadingTitle(panelId) {
        const titles = {
            'world-info': t`Loading World Info`,
            persona: t`Loading Personas`,
            'persona-editor': t`Loading Persona`,
        };
        return titles[panelId] ?? t`Loading Page`;
    }

    function revealDeferredCharacterPanel(host, content, mount, panelId) {
        if (!(host instanceof HTMLElement)) return Promise.resolve(false);
        let state = deferredCharacterPanels.get(host);
        if (!state) {
            state = { status: null, revision: 0, requested: false, reveal: null };
            deferredCharacterPanels.set(host, state);
        }
        if (state.requested) return state.reveal;
        hideDeferredCharacterPanel(host, content);
        state.requested = true;
        const revision = ++state.revision;
        // A fast load shows no loading page, because the page waits like any other. This one keeps its place meanwhile, so that
        // no frame between the old panel and the new one is empty.
        const status = createStatusPage({ state: 'loading', title: getDeferredPanelLoadingTitle(panelId), reserveSpace: true, busy: host });
        status.element.classList.add('sb-character-panel-loading');
        host.after(status.element);
        state.status = status;
        const isCurrent = () => state.requested && state.revision === revision;
        state.reveal = (async () => {
            const controller = await mount();
            await controller?.ready;
            if (!controller || !isCurrent()) return false;
            await controller.prepareReveal?.();
            if (!isCurrent()) return false;
            dismissCharacterPanelStatus(state);
            host.hidden = false;
            host.setAttribute('aria-hidden', 'false');
            content?.setAttribute('aria-hidden', 'false');
            controller.onReveal?.();
            return controller;
        })().catch(error => {
            if (isCurrent()) {
                state.requested = false;
                status.update({ state: 'error', title: t`Page Not Loaded`, description: t`Reload the page or reopen Characters to try again` });
            }
            throw error;
        });
        state.reveal.catch(error => console.warn('[SillyBunny] Could not reveal the character panel.', error));
        return state.reveal;
    }

    function setCharacterPersonaPanelVisible(visible) {
        const host = visible ? ensureCharacterPersonaPanel() : document.getElementById('sb_character_persona_panel');
        const content = document.getElementById('PersonaManagement');
        if (!visible) return hideDeferredCharacterPanel(host, content);
        const revealPromise = revealDeferredCharacterPanel(host, content, () => {
            personaListMountPromise ??= Promise.all([import('../sillybunny-persona-list.js'), loadPanelStylesheets('characters:persona')]).then(async ([module]) => {
                const controller = module.mountPersonaList(content);
                await controller.ready;
                return controller;
            }).catch(error => {
                personaListMountPromise = null;
                throw error;
            });
            return personaListMountPromise;
        }, 'persona');
        onRevealPromise(revealPromise);
        return revealPromise;
    }

    function setCharacterPersonaEditorPanelVisible(visible) {
        const host = visible ? ensureCharacterPersonaEditorPanel() : document.getElementById('sb_character_persona_editor_panel');
        if (!visible) return hideDeferredCharacterPanel(host);
        const revealPromise = revealDeferredCharacterPanel(host, host, () => {
            personaEditorMountPromise ??= Promise.all([import('../sillybunny-persona-editor.js'), loadPanelStylesheets('characters:persona-editor')])
                .then(([module]) => module.mountPersonaEditor(host))
                .catch(error => {
                    personaEditorMountPromise = null;
                    throw error;
                });
            return personaEditorMountPromise;
        }, 'persona-editor');
        onRevealPromise(revealPromise);
        return revealPromise;
    }

    function setCharacterImportPanelVisible(visible) {
        const host = document.getElementById('sb_character_import_panel');
        if (!visible) return hideDeferredCharacterPanel(host);
        const revealPromise = revealDeferredCharacterPanel(host, host, () => {
            characterImportMountPromise ??= import('../sillybunny-character-import.js').then(async module => {
                await module.loadCharacterImportStyles(getPanelStylesheets('characters:import'));
                const controller = module.mountCharacterImport(host);
                await controller.ready;
                return controller;
            }).catch(error => {
                characterImportMountPromise = null;
                throw error;
            });
            return characterImportMountPromise;
        });
        onRevealPromise(revealPromise);
        return revealPromise;
    }

    function setCharacterWorldInfoPanelVisible(visible, { preserveLayout = false } = {}) {
        const host = visible ? ensureCharacterWorldInfoPanel() : document.getElementById('sb_character_world_info_panel');
        const content = document.getElementById('WorldInfo');
        if (!visible) return hideDeferredCharacterPanel(host, content, { preserveLayout });
        const revealPromise = revealDeferredCharacterPanel(host, content, () => {
            worldInfoEditorMountPromise ??= import('../sillybunny-world-info-editor.js').then(async module => {
                await Promise.all(getPanelStylesheets('characters:world-info').map(stylesheet =>
                    window.SillyBunnyAssets?.loadStylesheetAsync(stylesheet.href, { id: stylesheet.id })));
                const controller = module.mountWorldInfoEditor(content);
                await controller.ready;
                return controller;
            }).catch(error => {
                worldInfoEditorMountPromise = null;
                throw error;
            });
            return worldInfoEditorMountPromise;
        }, 'world-info');
        onRevealPromise(revealPromise);
        return revealPromise;
    }

    /** The pages that load on first use, by the menu type of the panel that shows them. */
    const deferredPanels = {
        persona: setCharacterPersonaPanelVisible,
        persona_edit: setCharacterPersonaEditorPanelVisible,
        import: setCharacterImportPanelVisible,
        'world-info': setCharacterWorldInfoPanelVisible,
    };

    function hideDeferredPanels({ except = null } = {}) {
        for (const [menuType, setVisible] of Object.entries(deferredPanels)) {
            if (menuType !== except) setVisible(false);
        }
    }

    function setCharacterEditorEmptyState(visible) {
        let emptyState = document.getElementById('sb_character_editor_empty');

        if (emptyState instanceof HTMLElement) {
            if (!emptyState.classList.contains('sb-status-page')) {
                // The page in the markup is replaced by the shared one, which keeps its id and the id of its one button. The list's New action creates.
                const page = createStatusPage({
                    state: 'empty',
                    icon: 'address-card',
                    title: t`No Character Selected`,
                    description: t`Choose a character from the list, or create a new one`,
                    compact: true,
                    actions: [
                        { id: 'sb_character_empty_browse', label: t`Browse Characters`, primary: true, onActivate: () => { void showCharacterListView(); } },
                    ],
                });
                page.element.id = emptyState.id;
                emptyState.replaceWith(page.element);
                emptyState = page.element;
            }
            emptyState.hidden = !visible;
        }

        syncCharacterTitlebarVisibility();
    }

    function hideCharacterMainPanels() {
        const infoPanel = document.getElementById('result_info');
        const pinAndTabs = document.getElementById('rm_PinAndTabs');
        const characterEditor = document.getElementById('rm_ch_create_block');
        const groupEditor = document.getElementById('rm_group_chats_block');
        const characterList = document.getElementById('rm_characters_block');

        if (infoPanel instanceof HTMLElement) {
            infoPanel.style.display = 'none';
        }

        if (pinAndTabs instanceof HTMLElement) {
            pinAndTabs.style.display = 'none';
        }

        if (characterEditor instanceof HTMLElement) {
            characterEditor.style.display = 'none';
            characterEditor.style.visibility = 'hidden';
            characterEditor.style.pointerEvents = 'none';
        }

        if (groupEditor instanceof HTMLElement) {
            groupEditor.style.display = 'none';
            groupEditor.style.visibility = 'hidden';
            groupEditor.style.pointerEvents = 'none';
        }

        if (characterList instanceof HTMLElement) {
            characterList.style.display = 'none';
            characterList.style.visibility = 'hidden';
            characterList.style.pointerEvents = 'none';
        }
    }

    async function revealCharacterListView(view, revision) {
        setCharacterEditorEmptyState(false);
        hideDeferredPanels();
        const panel = getCharacterPanel();
        const normalizedView = view === 'groups' ? 'groups' : 'characters';
        setLastTab(normalizedView);

        setCharacterPanelMenuType(panel, normalizedView);

        syncCharacterListControls(normalizedView);
        const listController = await mountCharacterListController();
        if (revision !== characterListViewRevision) return false;
        await setCharacterListEntityView(normalizedView);
        if (revision !== characterListViewRevision) return false;

        // SillyBunny: list navigation has one render and no synthetic upstream Back refresh.
        for (const id of ['result_info', 'rm_PinAndTabs', 'rm_ch_create_block', 'rm_group_chats_block']) {
            const element = document.getElementById(id);
            if (!(element instanceof HTMLElement)) continue;
            element.classList.remove('sb-active-right-menu');
            element.style.display = 'none';
            element.style.visibility = 'hidden';
            element.style.pointerEvents = 'none';
        }
        const list = document.getElementById('rm_characters_block');
        if (list instanceof HTMLElement) {
            list.classList.add('sb-active-right-menu');
            list.style.display = 'flex';
            list.style.opacity = '1';
            list.style.visibility = 'visible';
            list.style.pointerEvents = 'auto';
        }
        setCharacterPanelMenuType(panel, normalizedView);
        syncCharacterListControls(normalizedView);
        syncCharacterShellTabs(normalizedView);
        await listController.revealActiveEntity(() => revision === characterListViewRevision);
        return true;
    }

    function showCharacterListView(view = 'characters') {
        const listPromise = revealCharacterListView(view, ++characterListViewRevision);
        listPromise.catch(error => console.warn('[SillyBunny] Could not reveal the character list.', error));
        onListViewPromise(listPromise);
        return listPromise;
    }

    function showCharacterEditorEmptyState() {
        const panel = getCharacterPanel();
        const infoPanel = document.getElementById('result_info');
        const pinAndTabs = document.getElementById('rm_PinAndTabs');
        const characterEditor = document.getElementById('rm_ch_create_block');
        const groupEditor = document.getElementById('rm_group_chats_block');
        const characterList = document.getElementById('rm_characters_block');

        setCharacterPanelMenuType(panel, 'editor_empty');
        hideDeferredPanels();
        syncCharacterListControls('characters');
        setCharacterEditorEmptyState(true);

        if (infoPanel instanceof HTMLElement) {
            infoPanel.style.display = 'none';
        }

        if (pinAndTabs instanceof HTMLElement) {
            pinAndTabs.style.display = 'none';
        }

        if (characterEditor instanceof HTMLElement) {
            characterEditor.classList.remove('sb-active-right-menu');
            characterEditor.style.display = 'none';
            characterEditor.style.visibility = 'hidden';
            characterEditor.style.pointerEvents = 'none';
        }

        if (groupEditor instanceof HTMLElement) {
            groupEditor.classList.remove('sb-active-right-menu');
            groupEditor.style.display = 'none';
            groupEditor.style.visibility = 'hidden';
            groupEditor.style.pointerEvents = 'none';
        }

        if (characterList instanceof HTMLElement) {
            characterList.classList.remove('sb-active-right-menu');
            characterList.style.display = 'none';
            characterList.style.visibility = 'hidden';
            characterList.style.pointerEvents = 'none';
        }

        syncCharacterShellTabs('editor');
    }

    function focusCharacterPanelTab(tabId) {
        const button = getCharacterPanel()?.querySelector(`[data-sb-character-tab="${CSS.escape(tabId)}"]`);

        if (button instanceof HTMLElement) {
            button.focus({ preventScroll: true });
        }
    }

    function openCharacterWorldInfoTab() {
        const panel = getCharacterPanel();
        setLastTab('world-info');

        applyMobileSurfaceExclusivity(resolveExclusiveCharacterPanelOpen(isMobileViewport()));
        setCharacterPanelMenuType(panel, 'world-info');
        preloadPanelStylesheets('characters', 'world-info');
        setCharacterEditorEmptyState(false);
        hideDeferredPanels({ except: 'world-info' });
        syncCharacterListControls('characters');
        const revealPromise = setCharacterWorldInfoPanelVisible(true);
        hideCharacterMainPanels();

        syncDrawerIconState('#WIDrawerIcon', true);
        syncCharacterShellTabs('world-info');
        syncCharacterTitlebarVisibility();
        window.requestAnimationFrame(() => focusCharacterPanelTab('world-info'));
        return revealPromise;
    }

    function openCharacterPersonaTab() {
        const panel = getCharacterPanel();
        setLastTab('persona');

        preloadPanelStylesheets('characters', 'persona');
        setCharacterPanelMenuType(panel, 'persona');
        setCharacterEditorEmptyState(false);
        hideDeferredPanels({ except: 'persona' });
        syncCharacterListControls('characters');
        const revealPromise = setCharacterPersonaPanelVisible(true);
        hideCharacterMainPanels();

        syncCharacterShellTabs('persona');
        syncCharacterTitlebarVisibility();
        return revealPromise;
    }

    /** The Editor tab, on the persona that it was opened for. */
    function openCharacterPersonaEditorTab() {
        setLastTab('editor');
        setCharacterPanelMenuType(getCharacterPanel(), 'persona_edit');
        setCharacterEditorEmptyState(false);
        hideDeferredPanels({ except: 'persona_edit' });
        syncCharacterListControls('characters');
        const revealPromise = setCharacterPersonaEditorPanelVisible(true);
        hideCharacterMainPanels();

        syncCharacterShellTabs('editor');
        syncCharacterTitlebarVisibility();
        return revealPromise;
    }

    function openCharacterImportTab() {
        const panel = getCharacterPanel();
        setLastTab('import');

        setCharacterPanelMenuType(panel, 'import');
        setCharacterEditorEmptyState(false);
        hideDeferredPanels({ except: 'import' });
        syncCharacterListControls('characters');
        const revealPromise = setCharacterImportPanelVisible(true);
        hideCharacterMainPanels();

        syncCharacterShellTabs('import');
        syncCharacterTitlebarVisibility();
        return revealPromise;
    }

    function preserveCharacterImportTab() {
        const panel = getCharacterPanel();

        if (panel instanceof HTMLElement && panel.dataset.menuType !== 'import') {
            return;
        }

        setCharacterEditorEmptyState(false);
        hideDeferredPanels({ except: 'import' });
        syncCharacterListControls('characters');
        setCharacterImportPanelVisible(true);
        hideCharacterMainPanels();
        syncCharacterShellTabs('import');
        syncCharacterTitlebarVisibility();
    }

    async function refreshActiveCharacterBeforeEditorOpen() {
        const context = getSillyTavernContext();
        const characterId = context?.characterId;
        const avatar = context?.groupId ? null : context?.characters?.[characterId]?.avatar;

        if (!avatar) {
            return;
        }

        try {
            await flushCharacterSaveDebounced();
            const refreshedContext = getSillyTavernContext();
            const refreshedCharacterId = refreshedContext?.characterId;
            const refreshedAvatar = refreshedContext?.groupId ? null : refreshedContext?.characters?.[refreshedCharacterId]?.avatar;
            await getOneCharacter(refreshedAvatar || avatar);
        } catch (error) {
            console.warn('Failed to refresh character before opening editor.', error);
        }
    }

    async function showActiveCharacterEditor() {
        if (!hasActiveCharacterChat()) {
            return false;
        }

        const selectedCharacterButton = document.getElementById('rm_button_selected_ch');
        if (!(selectedCharacterButton instanceof HTMLElement)) {
            return false;
        }

        await refreshActiveCharacterBeforeEditorOpen();
        selectedCharacterButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        setCharacterEditorEmptyState(false);
        hideDeferredPanels();
        syncCharacterShellTabs('editor');
        return true;
    }

    async function openCharacterEditorTab() {
        setLastTab('editor');
        setCharacterEditorEmptyState(false);
        hideDeferredPanels();

        if (await showActiveCharacterEditor()) {
            return true;
        }

        showCharacterEditorEmptyState();
        return false;
    }

    async function openCreatorNotesFullscreen() {
        const context = getSillyTavernContext();
        const spoiler = document.getElementById('creator_notes_spoiler');

        if (!context?.callGenericPopup || !spoiler) {
            return;
        }

        // Move the rendered node instead of re-rendering it: formatCreatorNotes() scopes embedded
        // <custom-style> rules to '#creator_notes_spoiler ', and the live textarea sync keeps writing
        // to this same element while the popup is open.
        const anchor = document.createComment('sb-creator-notes-fullscreen');
        spoiler.replaceWith(anchor);

        const wrapper = document.createElement('div');
        wrapper.className = 'sb-creator-notes-fullscreen';
        // SillyBunny: the notes body is a document, so its Window body uses the View surface.
        wrapper.classList.add('sb-document');
        wrapper.append(spoiler);

        try {
            // SillyBunny: formatted Creator's Notes use the shared Window body without changing the live node.
            await context.callGenericPopup(wrapper, context.POPUP_TYPE.TEXT, '', { tier: 'window', title: t`Creator's Notes`, wide: true, large: true });
        } finally {
            if (anchor.isConnected) {
                anchor.replaceWith(spoiler);
            } else {
                document.querySelector('.sb-creator-notes-preview__body')?.prepend(spoiler);
            }
        }
    }

    function syncForMenuType(menuType) {
        setCharacterEditorEmptyState(menuType === 'editor_empty');
        hideDeferredPanels({ except: menuType });
        deferredPanels[menuType]?.(true);
    }

    function hidePanelsOnClose() {
        hideDeferredPanels({ except: 'world-info' });
        setCharacterWorldInfoPanelVisible(false, { preserveLayout: true });
    }

    return {
        syncCharacterListControls,
        bumpListViewRevision,
        showCharacterListView,
        openCharacterWorldInfoTab,
        openCharacterPersonaTab,
        openCharacterPersonaEditorTab,
        openCharacterImportTab,
        preserveCharacterImportTab,
        openCharacterEditorTab,
        openCreatorNotesFullscreen,
        syncForMenuType,
        hidePanelsOnClose,
    };
}
