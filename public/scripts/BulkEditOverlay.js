'use strict';

import {
    clearChat,
    characterGroupOverlay,
    characters,
    event_types,
    eventSource,
    getCharacters,
    getRequestHeaders,
    buildAvatarList,
    characterToEntity,
    groupToEntity,
    printMessages,
    printCharactersDebounced,
    deleteCharacter,
    resetChatState,
} from '../script.js';

import { favsToHotswap } from './RossAscends-mods.js';
import { loader } from './action-loader.js';
// SillyBunny: group-list bulk actions share the upstream character overlay.
import { groups, resetSelectedGroup, selected_group } from './group-chats.js';
import { convertCharacterToPersona } from './personas.js';
import { callGenericPopup, POPUP_TYPE } from './popup.js';
import { confirmVerb } from './sillybunny-delete-confirm.js'; // SillyBunny: names a confirm's response with a verb.
import { createTagInput, getTagKeyForEntity, getTagsList, printTagList, tag_map, compareTagsForSort, removeTagFromMap, importTags, tag_import_setting } from './tags.js';
import { t } from './i18n.js';
import { runAfterSave } from './sillybunny-request-errors.js'; // SillyBunny: what follows a saved change does not fail it.
// SillyBunny: retain the upstream tag controls and listeners inside the shared Dialog frame.
import { openDialog } from './sillybunny-editor/dialog.js';

function getBulkEntity(id) {
    if (typeof id === 'number') {
        return characters[id] ? characterToEntity(characters[id], id) : null;
    }

    const group = groups.find(item => String(item.id) === id);
    return group ? groupToEntity(group) : null;
}

/**
 * Static object representing the actions of the
 * character context menu override.
 */
class CharacterContextMenu {
    /**
     * Tag one or more characters,
     * opens a popup.
     *
     * @param {Array<number|string>} selectedCharacters
     */
    static tag = (selectedCharacters) => {
        characterGroupOverlay.bulkTagPopupHandler.show(selectedCharacters);
    };

    /**
     * Duplicate one or more characters
     *
     * @param {number} characterId
     * @returns {Promise<any>}
     */
    static duplicate = async (characterId) => {
        const character = CharacterContextMenu.#getCharacter(characterId);
        const body = { avatar_url: character.avatar };

        const result = await fetch('/api/characters/duplicate', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(body),
        });

        if (!result.ok) {
            throw new Error('Character not duplicated');
        }

        const data = await result.json();
        await eventSource.emit(event_types.CHARACTER_DUPLICATED, { oldAvatar: body.avatar_url, newAvatar: data.path });
    };

    /**
     * Favorite a character
     * and highlight it.
     *
     * @param {number} characterId
     * @returns {Promise<void>}
     */
    static favorite = async (characterId) => {
        const character = CharacterContextMenu.#getCharacter(characterId);
        // SillyBunny: bulk selections can include deleted indices or cards without extensions metadata, which would otherwise throw.
        if (!character) {
            return;
        }
        const newFavState = !character.data?.extensions?.fav;

        const data = {
            name: character.name,
            avatar: character.avatar,
            data: {
                extensions: {
                    fav: newFavState,
                },
            },
            fav: newFavState,
        };

        const mergeResponse = await fetch('/api/characters/merge-attributes', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(data),
        });

        if (!mergeResponse.ok) {
            mergeResponse.json().then(json => toastr.error(`Character not saved. Error: ${json.message}. Field: ${json.error}`));
            return;
        }

        // SillyBunny: virtualized and collapsed character rows may not be mounted in the DOM.
        const element = document.getElementById(`CharID${characterId}`);
        element?.classList.toggle('is_fav', newFavState);
    };

    /**
     * Convert one or more characters to persona,
     * may open a popup for one or more characters.
     *
     * @param {number} characterId
     * @returns {Promise<void>}
     */
    static persona = async (characterId) => void (await convertCharacterToPersona(characterId));

    /**
     * Delete one or more characters,
     * opens a popup.
     *
     * @param {string|string[]} characterKey
     * @param {boolean} [deleteChats]
     * @returns {Promise<void>}
     */
    static delete = async (characterKey, deleteChats = false) => {
        await deleteCharacter(characterKey, { deleteChats: deleteChats });
    };

    static #getCharacter = (characterId) => characters[characterId] ?? null;

    /**
     * Show the context menu at the given position
     *
     * @param positionX
     * @param positionY
     */
    static show = (positionX, positionY) => {
        let contextMenu = document.getElementById(BulkEditOverlay.contextMenuId);
        contextMenu.style.left = `${positionX}px`;
        contextMenu.style.top = `${positionY}px`;

        document.getElementById(BulkEditOverlay.contextMenuId).classList.remove('hidden');

        // Adjust position if context menu is outside of viewport
        const boundingRect = contextMenu.getBoundingClientRect();
        if (boundingRect.right > window.innerWidth) {
            contextMenu.style.left = `${positionX - (boundingRect.right - window.innerWidth)}px`;
        }
        if (boundingRect.bottom > window.innerHeight) {
            contextMenu.style.top = `${positionY - (boundingRect.bottom - window.innerHeight)}px`;
        }
    };

    /**
     * Hide the context menu
     */
    static hide = () => document.getElementById(BulkEditOverlay.contextMenuId).classList.add('hidden');

    /**
     * Sets up the context menu for the given overlay
     *
     * @param characterGroupOverlay
     */
    constructor(characterGroupOverlay) {
        const contextMenuItems = [
            { id: 'character_context_menu_favorite', callback: characterGroupOverlay.handleContextMenuFavorite },
            { id: 'character_context_menu_duplicate', callback: characterGroupOverlay.handleContextMenuDuplicate },
            { id: 'character_context_menu_delete', callback: characterGroupOverlay.handleContextMenuDelete },
            { id: 'character_context_menu_persona', callback: characterGroupOverlay.handleContextMenuPersona },
            { id: 'character_context_menu_tag', callback: characterGroupOverlay.handleContextMenuTag },
        ];

        contextMenuItems.forEach(contextMenuItem => document.getElementById(contextMenuItem.id).addEventListener('click', contextMenuItem.callback));
    }
}

/**
 * Represents a tag control not bound to a single character
 */
class BulkTagPopupHandler {
    #dialog = null;

    /**
     * The entity keys for this popup
     * @type {Array<number|string>}
     */
    characterIds;

    /**
     * A storage of the current mutual tags, as calculated by getMutualTags()
     * @type {object[]}
     */
    currentMutualTags;

    /**
     * Sets up the bulk popup menu handler for the given overlay.
     *
     * Characters can be passed in with the show() call.
     */
    constructor() { }

    /**
     * Gets the HTML as a string that is going to be the popup for the bulk tag edit
     *
     * @returns String containing the html for the popup
     */
    #getHtml = () => {
        const characterData = JSON.stringify({ characterIds: this.characterIds });
        const isGroups = this.characterIds.some(id => typeof id === 'string');
        const noun = isGroups ? 'groups' : 'characters';
        const importButtons = isGroups ? '' : `
                        <div id="bulk_tag_popup_import_all_tags" class="menu_button" title="Import all tags from selected characters" data-i18n="[title]Import all tags from selected characters">
                            Import All
                        </div>
                        <div id="bulk_tag_popup_import_existing_tags" class="menu_button" title="Import existing tags from selected characters" data-i18n="[title]Import existing tags from selected characters">
                            Import Existing
                        </div>`;
        // SillyBunny: The shared entry class keeps this adopted field aligned with framed dialog searches.
        return `<div id="bulk_tag_shadow_popup">
            <div id="bulk_tag_popup" class="wider_dialogue_popup">
                <div id="bulk_tag_popup_holder">
                    <!-- SillyBunny: capitalisation by DESIGN.md -->
                    <h3 class="marginBot5">Modify Tags of ${this.characterIds.length} ${noun}</h3>
                    <small class="bulk_tags_desc m-b-1">Add or remove the mutual tags of all selected ${noun}.${isGroups ? '' : ' Import all or existing tags for all selected characters.'}</small>
                    <div id="bulk_tags_avatars_block" class="avatars_inline avatars_inline_small tags tags_inline"></div>
                    <br>
                    <div id="bulk_tags_div" class="marginBot5" data-characters='${characterData}'>
                        <div class="tag_controls">
                            <!-- SillyBunny: use the shared entry metrics without changing the upstream input. -->
                            <input id="bulkTagInput" class="text_pole sb-dialog__entry tag_input wide100p margin0" data-i18n="[placeholder]Search / Create Tags" placeholder="Search / Create tags" maxlength="25" />
                            <div class="tags_view menu_button fa-solid fa-tags" title="View all tags" data-i18n="[title]View all tags"></div>
                        </div>
                        <div id="bulkTagList" class="m-t-1 tags"></div>
                    </div>
                    <div id="dialogue_popup_controls" class="m-t-1">
                        <!-- SillyBunny: All and Mutual are label-only buttons (an icon or a label, not both). -->
                        <!-- SillyBunny: capitalisation by DESIGN.md -->
                        <div id="bulk_tag_popup_reset" class="menu_button" title="Remove All Tags From the Selected ${noun}" data-i18n="[title]Remove all tags from the selected characters">
                            All
                        </div>
                        <div id="bulk_tag_popup_remove_mutual" class="menu_button" title="Remove all mutual tags from the selected ${noun}" data-i18n="[title]Remove all mutual tags from the selected characters">
                            Mutual
                        </div>
                        ${importButtons}
                        <div id="bulk_tag_popup_cancel" class="menu_button" data-i18n="Cancel">Close</div>
                    </div>
                </div>
            </div>
        </div>`;
    };

    /**
     * Append and show the tag control
     *
     * @param {Array<number|string>} characterIds - The entities that are shown inside the popup
     */
    show(characterIds) {
        // shallow copy character ids persistently into this tooltip
        this.characterIds = characterIds.slice();

        if (this.characterIds.length == 0) {
            console.log('No entities selected for bulk edit tags.');
            return;
        }

        const template = document.createElement('template');
        template.innerHTML = this.#getHtml();
        const popupElement = template.content.querySelector('#bulk_tag_shadow_popup');
        const heading = popupElement?.querySelector('#bulk_tag_popup h3');
        const closeButton = popupElement?.querySelector('#bulk_tag_popup_cancel');
        if (!(popupElement instanceof HTMLElement) || !(heading instanceof HTMLElement)) {
            throw new Error('Bulk tag editor markup is incomplete.');
        }

        const title = heading.textContent.trim();
        heading.hidden = true;
        if (closeButton instanceof HTMLElement) closeButton.hidden = true;
        // SillyBunny: the shared frame supplies the title and Close action while the legacy IDs stay queryable.
        this.#dialog = openDialog({ tier: 'dialog', title, content: popupElement, className: 'sb-bulk-tag-dialog' });

        const entities = this.characterIds.map(getBulkEntity).filter(Boolean);
        buildAvatarList($('#bulk_tags_avatars_block'), entities);

        // Print the tag list with all mutuable tags, marking them as removable. That is the initial fill
        printTagList($('#bulkTagList'), { tags: () => this.getMutualTags(), tagOptions: { removable: true } });

        // Tag input with resolvable list for the mutual tags to get redrawn, so that newly added tags get sorted correctly
        createTagInput('#bulkTagInput', '#bulkTagList', { tags: () => this.getMutualTags(), tagOptions: { removable: true } });

        document.querySelector('#bulk_tag_popup_reset').addEventListener('click', this.resetTags.bind(this));
        document.querySelector('#bulk_tag_popup_remove_mutual').addEventListener('click', this.removeMutual.bind(this));
        document.querySelector('#bulk_tag_popup_cancel').addEventListener('click', this.hide.bind(this));
        document.querySelector('#bulk_tag_popup_import_all_tags')?.addEventListener('click', this.importAllTags.bind(this));
        document.querySelector('#bulk_tag_popup_import_existing_tags')?.addEventListener('click', this.importExistingTags.bind(this));
    }

    /**
     * Import existing tags for all selected characters
     */
    async importExistingTags() {
        for (const characterId of this.characterIds) {
            await importTags(characters[characterId], { importSetting: tag_import_setting.ONLY_EXISTING });
        }

        $('#bulkTagList').empty();
    }

    /**
     * Import all tags for all selected characters
     */
    async importAllTags() {
        for (const characterId of this.characterIds) {
            await importTags(characters[characterId], { importSetting: tag_import_setting.ALL });
        }

        $('#bulkTagList').empty();
    }

    /**
     * Builds a list of all tags that the provided characters have in common.
     *
     * @returns {Array<object>} A list of mutual tags
     */
    getMutualTags() {
        if (this.characterIds.length == 0) {
            return [];
        }

        if (this.characterIds.length === 1) {
            // Just use tags of the single character
            return getTagsList(getTagKeyForEntity(this.characterIds[0]));
        }

        // Find mutual tags for multiple characters
        const allTags = this.characterIds.map(cid => getTagsList(getTagKeyForEntity(cid)));
        const mutualTags = allTags.reduce((mutual, characterTags) =>
            mutual.filter(tag => characterTags.some(cTag => cTag.id === tag.id)),
        );

        this.currentMutualTags = mutualTags.sort(compareTagsForSort);
        return this.currentMutualTags;
    }

    /**
     * Hide and remove the tag control
     */
    hide() {
        // SillyBunny: the frame owns removal after its close transition; the fallback covers an unframed compatibility node.
        if (this.#dialog) {
            const dialog = this.#dialog;
            this.#dialog = null;
            void dialog.close('close', 'close');
            return;
        }

        document.querySelector('#bulk_tag_shadow_popup')?.remove();

        // No need to redraw here, all tags actions were redrawn when they happened
    }

    /**
     * Empty the tag map for the given characters
     */
    resetTags() {
        for (const characterId of this.characterIds) {
            const key = getTagKeyForEntity(characterId);
            if (key) tag_map[key] = [];
        }

        $('#bulkTagList').empty();

        printCharactersDebounced();
    }

    /**
     * Remove the mutual tags for all given characters
     */
    removeMutual() {
        const mutualTags = this.getMutualTags();

        for (const characterId of this.characterIds) {
            for (const tag of mutualTags) {
                removeTagFromMap(tag.id, characterId.toString());
            }
        }

        $('#bulkTagList').empty();

        printCharactersDebounced();
    }
}

class BulkEditOverlayState {
    /**
     *
     * @type {number}
     */
    static browse = 0;

    /**
     *
     * @type {number}
     */
    static select = 1;
}

/**
 * Implement a SingletonPattern, allowing access to the group overlay instance
 * from everywhere via (new CharacterGroupOverlay())
 *
 * @type {Readonly<BulkEditOverlay>}
 */
let bulkEditOverlayInstance = null;

class BulkEditOverlay {
    static containerId = 'rm_print_characters_block';
    static contextMenuId = 'character_context_menu';
    static characterClass = 'character_select';
    static groupClass = 'group_select';
    static bogusFolderClass = 'bogus_folder_select';
    static selectModeClass = 'group_overlay_mode_select';
    static selectedClass = 'character_selected';
    static legacySelectedClass = 'bulk_select_checkbox';
    static bulkSelectedCountId = 'bulkSelectedCount';

    static longPressDelay = 2500;

    #state = BulkEditOverlayState.browse;
    #longPress = false;
    #stateChangeCallbacks = [];
    #selectedCharacters = [];
    #bulkTagPopupHandler = new BulkTagPopupHandler();
    // SillyBunny: the shared list owns selection, not the legacy overlay.
    #legacyRowSelectionEnabled = true;
    #bulkActionRunning = false;
    #stateChange = Promise.resolve();
    #notifyingSharedState = false;

    /**
     * @typedef {object} LastSelected - An object noting the last selected character and its state.
     * @property {number|string} [characterId] - The key of the last selected entity.
     * @property {boolean} [select] - The selected state of the last selected character. <c>true</c> if it was selected, <c>false</c> if it was deselected.
     */

    /**
     * @type {LastSelected} - An object noting the last selected character and its state.
     */
    lastSelected = { characterId: undefined, select: undefined };

    /**
     * Locks other pointer actions when the context menu is open
     *
     * @type {boolean}
     */
    #contextMenuOpen = false;

    /**
     * Whether the next character select should be skipped
     *
     * @type {boolean}
     */
    #cancelNextToggle = false;

    /**
     * Timer reference for the long-press hold detection
     *
     * @type {ReturnType<typeof setTimeout>|null}
     */
    #holdTimer = null;

    /**
     * @type HTMLElement
     */
    container = null;

    get state() {
        return this.#state;
    }

    set state(newState) {
        if (this.#state === newState) return;

        // SillyBunny: serialize legacy and shared notifications so rapid enter/exit preserves event order.
        this.#notifyStateChange(newState);
    }

    #notifyStateChange(newState, shared = false) {
        this.#stateChange = this.#stateChange.then(async () => {
            if (this.#state === newState) return;
            this.#notifyingSharedState = shared;
            try {
                await eventSource.emit(event_types.CHARACTER_GROUP_OVERLAY_STATE_CHANGE_BEFORE, newState);
                this.#state = newState;
                await eventSource.emit(event_types.CHARACTER_GROUP_OVERLAY_STATE_CHANGE_AFTER, this.state);
            } finally {
                this.#notifyingSharedState = false;
            }
        });
        return this.#stateChange;
    }

    // SillyBunny: shared selection preserves extension notifications without enabling legacy controls.
    /** Notifies the upstream state lifecycle for shared selection. @param {'select'|'browse'} state @returns {Promise<void>} */
    notifySharedSelectionState(state) {
        if (state !== 'select' && state !== 'browse') throw new TypeError(`Unknown shared selection state: ${state}`);
        return this.#notifyStateChange(BulkEditOverlayState[state], true);
    }

    get isLongPress() {
        return this.#longPress;
    }

    set isLongPress(longPress) {
        this.#longPress = longPress;
    }

    get stateChangeCallbacks() {
        return this.#stateChangeCallbacks;
    }

    /**
     *
     * @returns {Array<number|string>}
     */
    get selectedCharacters() {
        return this.#selectedCharacters;
    }

    // SillyBunny: leave the upstream action handlers usable without their selection UI.
    /** Whether legacy rows and bulk-button transports may drive selection. @returns {boolean} */
    get legacyRowSelectionEnabled() {
        return this.#legacyRowSelectionEnabled && !this.#notifyingSharedState;
    }

    /** Enables the upstream row-selection UI only when the shared list does not own it. @param {boolean} enabled */
    setLegacyRowSelectionEnabled(enabled) {
        if (this.#legacyRowSelectionEnabled === enabled) return;
        this.onPageUnload();
        this.#legacyRowSelectionEnabled = enabled;
        clearTimeout(this.#holdTimer);
        this.#holdTimer = null;
        this.isLongPress = false;
        // SillyBunny: clean original rows before the shared list detaches them, and restored container attributes on teardown.
        this.#resetLegacySelectionUI();
        if (enabled) this.onPageLoad();
        else this.notifySharedSelectionState('browse');
    }

    #resetLegacySelectionUI() {
        this.#contextMenuOpen = false;
        this.#cancelNextToggle = false;
        this.#enableClickEventsForCharacters();
        this.#enableClickEventsForDisabledElements();
        this.clearSelectedCharacters();
        this.disableContextMenu();
        this.#disableBulkEditButtonHighlight();
        CharacterContextMenu.hide();
        this.container.querySelectorAll('.bulk_select_checkbox').forEach(checkbox => checkbox.remove());
        this.#getDisabledElements().forEach(element => element.classList.remove('disabled'));
        this.container.classList.remove(BulkEditOverlay.selectModeClass, 'bulk_select');
    }

    /**
     * Runs an existing bulk handler on explicit ids, clearing selection even on cancellation or rejection.
     * @param {'favorite'|'tag'|'duplicate'|'persona'|'delete'} action
     * @param {Array<number|string>} entityIds Character indices as numbers; group ids as strings.
     * @returns {Promise<void>}
     */
    async runBulkAction(action, entityIds) {
        const handlers = {
            favorite: this.handleContextMenuFavorite,
            tag: this.handleContextMenuTag,
            duplicate: this.handleContextMenuDuplicate,
            persona: this.handleContextMenuPersona,
            delete: this.handleContextMenuDelete,
        };
        if (!Object.hasOwn(handlers, action)) throw new TypeError(`Unknown bulk action: ${action}`);
        if (!Array.isArray(entityIds) || entityIds.some(id => !(Number.isInteger(id) && id >= 0) && !(typeof id === 'string' && id.length))) {
            throw new TypeError('Bulk entity ids must be character indices or group ids.');
        }
        if (this.#bulkActionRunning) throw new Error('A bulk action is already running.');
        this.#bulkActionRunning = true;
        this.#selectedCharacters = [...entityIds];
        try {
            await handlers[action]();
        } finally {
            this.clearSelectedCharacters();
            this.#bulkActionRunning = false;
        }
    }

    /**
     * The instance of the bulk tag popup handler that handles tagging of all selected characters
     *
     * @returns {BulkTagPopupHandler}
     */
    get bulkTagPopupHandler() {
        return this.#bulkTagPopupHandler;
    }

    constructor() {
        if (bulkEditOverlayInstance instanceof BulkEditOverlay)
            return bulkEditOverlayInstance;

        this.container = document.getElementById(BulkEditOverlay.containerId);

        eventSource.on(event_types.CHARACTER_GROUP_OVERLAY_STATE_CHANGE_AFTER, this.handleStateChange);
        bulkEditOverlayInstance = Object.freeze(this);
    }

    /**
     * Set the overlay to browse mode
     */
    browseState = () => this.state = BulkEditOverlayState.browse;

    /**
     * Set the overlay to select mode
     */
    selectState = () => this.state = BulkEditOverlayState.select;

    /**
     * Remove event listeners added by onPageLoad
     */
    onPageUnload = () => {
        const elements = this.#getEnabledElements();
        elements.forEach(element => {
            element.removeEventListener('touchstart', this.handleHold);
            element.removeEventListener('mousedown', this.handleHold);
            element.removeEventListener('contextmenu', this.handleDefaultContextMenu);
            element.removeEventListener('touchend', this.handleLongPressEnd);
            element.removeEventListener('mouseup', this.handleLongPressEnd);
            element.removeEventListener('dragend', this.handleLongPressEnd);
            element.removeEventListener('touchmove', this.handleLongPressEnd);
        });
    };

    /**
     * Set up a Sortable grid for the loaded page
     */
    onPageLoad = () => {
        this.onPageUnload();
        // SillyBunny: page refreshes must not reset the shared list's selection or bind legacy gestures.
        if (!this.legacyRowSelectionEnabled) return;
        this.browseState();

        const elements = this.#getEnabledElements();
        // SillyBunny: mark non-canceling long-press touch listeners passive so compositor scrolling stays unblocked.
        elements.forEach(element => element.addEventListener('touchstart', this.handleHold, { passive: true }));
        elements.forEach(element => element.addEventListener('mousedown', this.handleHold));
        elements.forEach(element => element.addEventListener('contextmenu', this.handleDefaultContextMenu));

        elements.forEach(element => element.addEventListener('touchend', this.handleLongPressEnd, { passive: true }));
        elements.forEach(element => element.addEventListener('mouseup', this.handleLongPressEnd));
        elements.forEach(element => element.addEventListener('dragend', this.handleLongPressEnd));
        elements.forEach(element => element.addEventListener('touchmove', this.handleLongPressEnd, { passive: true }));

        // Cohee: It only triggers when clicking on a margin between the elements?
        // Feel free to fix or remove this, I'm not sure how to.
        //this.container.addEventListener('click', this.handleCancelClick);
    };

    /**
     * Handle state changes
     *
     *
     */
    handleStateChange = () => {
        // SillyBunny: shared transitions notify consumers but never bind the legacy selection UI.
        if (!this.legacyRowSelectionEnabled) {
            this.stateChangeCallbacks.forEach(callback => callback(this.state));
            return;
        }
        switch (this.state) {
            case BulkEditOverlayState.browse:
                this.#resetLegacySelectionUI();
                break;
            case BulkEditOverlayState.select:
                this.container.classList.add(BulkEditOverlay.selectModeClass);
                this.#disableClickEventsForCharacters();
                this.#disableClickEventsForDisabledElements();
                this.enableContextMenu();
                this.#enableBulkEditButtonHighlight();
                break;
        }

        this.stateChangeCallbacks.forEach(callback => callback(this.state));
    };

    /**
     * Block the browsers native context menu and
     * set a click event to hide the custom context menu.
     */
    enableContextMenu = () => {
        this.container.addEventListener('contextmenu', this.handleContextMenuShow);
        document.addEventListener('click', this.handleContextMenuHide);
    };

    /**
     * Remove event listeners, allowing the native browser context
     * menu to be opened.
     */
    disableContextMenu = () => {
        this.container.removeEventListener('contextmenu', this.handleContextMenuShow);
        document.removeEventListener('click', this.handleContextMenuHide);
    };

    handleDefaultContextMenu = (event) => {
        if (this.isLongPress) {
            event.preventDefault();
            event.stopPropagation();
            return false;
        }
    };

    /**
     * Opens menu on long-press.
     *
     * @param event - Pointer event
     */
    handleHold = (event) => {
        if (0 !== event.button && event.type !== 'touchstart') return;
        if (this.#contextMenuOpen) {
            this.#contextMenuOpen = false;
            this.#cancelNextToggle = true;
            CharacterContextMenu.hide();
            return;
        }

        let cancel = false;

        const cancelHold = (event) => cancel = true;
        this.container.addEventListener('mouseup', cancelHold);
        // SillyBunny: cancelHold never calls preventDefault(); keep container touchend passive.
        this.container.addEventListener('touchend', cancelHold, { passive: true });

        this.isLongPress = true;

        this.#holdTimer = setTimeout(() => {
            if (this.isLongPress && !cancel) {
                if (this.state === BulkEditOverlayState.browse) {
                    this.selectState();
                } else if (this.state === BulkEditOverlayState.select) {
                    this.#contextMenuOpen = true;
                    const [x, y] = this.#getContextMenuPosition(event);
                    CharacterContextMenu.show(x, y);
                }
            }

            this.container.removeEventListener('mouseup', cancelHold);
            this.container.removeEventListener('touchend', cancelHold);
        }, BulkEditOverlay.longPressDelay);
    };

    handleLongPressEnd = (event) => {
        this.isLongPress = false;
        if (this.#holdTimer) {
            clearTimeout(this.#holdTimer);
            this.#holdTimer = null;
        }
        if (this.#contextMenuOpen) event.stopPropagation();
    };

    handleCancelClick = () => {
        if (false === this.#contextMenuOpen) this.state = BulkEditOverlayState.browse;
        this.#contextMenuOpen = false;
    };

    /**
     * Returns the position of the mouse/touch location
     *
     * @param event
     * @returns {(boolean|number|*)[]}
     */
    #getContextMenuPosition = (event) => [
        event.clientX || event.touches[0].clientX,
        event.clientY || event.touches[0].clientY,
    ];

    #stopEventPropagation = (event) => {
        if (this.#contextMenuOpen) {
            this.handleContextMenuHide(event);
        }
        event.stopPropagation();
    };

    #enableClickEventsForDisabledElements = () => this.#getDisabledElements().forEach((element) => element.removeEventListener('click', this.#stopEventPropagation));

    #disableClickEventsForDisabledElements = () => this.#getDisabledElements().forEach((element) => element.addEventListener('click', this.#stopEventPropagation));

    #enableClickEventsForCharacters = () => this.#getEnabledElements().forEach(element => element.removeEventListener('click', this.toggleCharacterSelected));

    #disableClickEventsForCharacters = () => this.#getEnabledElements().forEach(element => element.addEventListener('click', this.toggleCharacterSelected));

    #enableBulkEditButtonHighlight = () => document.getElementById('bulkEditButton').classList.add('bulk_edit_overlay_active');

    #disableBulkEditButtonHighlight = () => document.getElementById('bulkEditButton').classList.remove('bulk_edit_overlay_active');

    // SillyBunny: group cards use data-grid but otherwise follow the same overlay flow.
    #getEnabledElements = () => [...this.container.getElementsByClassName(BulkEditOverlay.characterClass), ...this.container.getElementsByClassName(BulkEditOverlay.groupClass)];

    #getDisabledElements = () => [...this.container.getElementsByClassName(BulkEditOverlay.bogusFolderClass)];

    #getEntityKey = element => element.hasAttribute('data-chid')
        ? Number(element.getAttribute('data-chid'))
        : element.getAttribute('data-grid');

    toggleCharacterSelected = event => {
        event.stopPropagation();

        const character = event.currentTarget;

        if (!this.#contextMenuOpen && !this.#cancelNextToggle) {
            if (event.shiftKey) {
                // Shift click might have selected text that we don't want to. Unselect it.
                document.getSelection().removeAllRanges();

                this.handleShiftClick(character);
            } else {
                this.toggleSingleCharacter(character);
            }
        }

        this.#cancelNextToggle = false;
    };

    /**
     * When shift click was held down, this function handles the multi select of characters in a single click.
     *
     * If the last clicked character was deselected, and the current one was deselected too, it will deselect all currently selected characters between those two.
     * If the last clicked character was selected, and the current one was selected too, it will select all currently not selected characters between those two.
     * If the states do not match, nothing will happen.
     *
     * @param {HTMLElement} currentCharacter - The html element of the currently toggled character
     */
    handleShiftClick = (currentCharacter) => {
        const characterId = this.#getEntityKey(currentCharacter);
        const select = !this.selectedCharacters.includes(characterId);

        if (this.lastSelected.characterId !== undefined && this.lastSelected.select !== undefined) {
            // Only if select state and the last select state match we execute the range select
            if (select === this.lastSelected.select) {
                this.toggleCharactersInRange(currentCharacter, select);
            }
        }
    };

    /**
     * Toggles the selection of a given characters
     *
     * @param {HTMLElement} character - The html element of a character
     * @param {object} param1 - Optional params
     * @param {boolean} [param1.markState] - Whether the toggle of this character should be remembered as the last done toggle
     */
    toggleSingleCharacter = (character, { markState = true } = {}) => {
        const characterId = this.#getEntityKey(character);

        const select = !this.selectedCharacters.includes(characterId);
        const legacyBulkEditCheckbox = /** @type {HTMLInputElement} */ (character.querySelector('.' + BulkEditOverlay.legacySelectedClass));

        if (select) {
            character.classList.add(BulkEditOverlay.selectedClass);
            if (legacyBulkEditCheckbox) legacyBulkEditCheckbox.checked = true;
            this.#selectedCharacters.push(characterId);
        } else {
            character.classList.remove(BulkEditOverlay.selectedClass);
            if (legacyBulkEditCheckbox) legacyBulkEditCheckbox.checked = false;
            this.#selectedCharacters = this.#selectedCharacters.filter(item => characterId !== item);
        }

        this.updateSelectedCount();

        if (markState) {
            this.lastSelected.characterId = characterId;
            this.lastSelected.select = select;
        }
    };

    /**
     * Updates the selected count element with the current count
     *
     * @param {number} [countOverride] - optional override for a manual number to set
     */
    updateSelectedCount = (countOverride = undefined) => {
        const count = countOverride ?? this.selectedCharacters.length;
        $(`#${BulkEditOverlay.bulkSelectedCountId}`).text(count).attr('title', `${count} Selected`); // SillyBunny: capitalisation by DESIGN.md
    };

    /**
     * Toggles the selection of characters in a given range.
     * The range is provided by the given character and the last selected one remembered in the selection state.
     *
     * @param {HTMLElement} currentCharacter - The html element of the currently toggled character
     * @param {boolean} select - <c>true</c> if the characters in the range are to be selected, <c>false</c> if deselected
     */
    toggleCharactersInRange = (currentCharacter, select) => {
        const currentCharacterId = this.#getEntityKey(currentCharacter);
        const characters = this.#getEnabledElements();

        const startIndex = characters.findIndex(c => this.#getEntityKey(c) === this.lastSelected.characterId);
        const endIndex = characters.findIndex(c => this.#getEntityKey(c) === currentCharacterId);

        for (let i = Math.min(startIndex, endIndex); i <= Math.max(startIndex, endIndex); i++) {
            const character = characters[i];
            const characterId = this.#getEntityKey(character);
            const isCharacterSelected = this.selectedCharacters.includes(characterId);

            // Only toggle the character if it wasn't on the state we have are toggling towards.
            // Also doing a weird type check, because typescript checker doesn't like the return of 'querySelectorAll'.
            if ((select && !isCharacterSelected || !select && isCharacterSelected) && character instanceof HTMLElement) {
                this.toggleSingleCharacter(character, { markState: currentCharacterId === characterId });
            }
        }
    };

    handleContextMenuShow = (event) => {
        event.preventDefault();
        const [x, y] = this.#getContextMenuPosition(event);
        CharacterContextMenu.show(x, y);
        this.#contextMenuOpen = true;
    };

    handleContextMenuHide = (event) => {
        let contextMenu = document.getElementById(BulkEditOverlay.contextMenuId);
        if (false === contextMenu.contains(event.target)) {
            CharacterContextMenu.hide();
            this.#contextMenuOpen = false;
        }
    };

    /**
     * Concurrently handle character favorite requests.
     *
     * @returns {Promise<void>}
     */
    handleContextMenuFavorite = async () => {
        const promises = [];

        for (const characterId of this.selectedCharacters) {
            promises.push(CharacterContextMenu.favorite(characterId));
        }

        await Promise.allSettled(promises);
        await runAfterSave(t`The character list could not be updated`, getCharacters); // SillyBunny: the change is saved by now.
        await favsToHotswap();
        this.browseState();
    };

    /**
     * Concurrently handle character duplicate requests.
     *
     * @returns {Promise<number>}
     */
    handleContextMenuDuplicate = () => Promise.all(this.selectedCharacters.map(async characterId => CharacterContextMenu.duplicate(characterId)))
        .then(() => runAfterSave(t`The character list could not be updated`, getCharacters)) // SillyBunny: the copies are there by now.
        .then(() => this.browseState());

    /**
     * Sequentially handle all character-to-persona conversions.
     *
     * @returns {Promise<void>}
     */
    handleContextMenuPersona = async () => {
        for (const characterId of this.selectedCharacters) {
            await CharacterContextMenu.persona(characterId);
        }

        this.browseState();
    };

    /**
     * Gets the HTML as a string that is displayed inside the popup for the bulk delete
     *
     * @param {Array<number|string>} entityIds - The entities that are shown inside the popup
     * @param {boolean} isGroups - Whether the entities are groups
     * @returns String containing the html for the popup content
     */
    static #getDeletePopupContentHtml = (entityIds, isGroups) => {
        const noun = isGroups ? 'groups' : 'characters';
        const deleteOptions = isGroups
            ? '<p>This will also delete all your chats with that group. If you want to delete a single conversation, select a "View past chats" option in the lower left menu.</p>'
            : `<div id="bulk_delete_options" class="m-b-1">
                <label for="del_char_checkbox" class="checkbox_label justifyCenter">
                    <input type="checkbox" id="del_char_checkbox" />
                    <span>Also delete the chat files</span>
                </label>
            </div>`;
        return `
            <h3 class="marginBot5">Delete ${entityIds.length} ${noun}?</h3>
            <span class="bulk_delete_note">
                <i class="fa-solid fa-triangle-exclamation warning margin-r5"></i>
                <b>THIS IS PERMANENT!</b>
            </span>
            <div id="bulk_delete_avatars_block" class="avatars_inline avatars_inline_small tags tags_inline m-t-1"></div>
            <br>
            ${deleteOptions}`;
    };

    #deleteGroups = async (groupIds) => {
        let deletedSelectedGroup = false;

        try {
            for (const id of groupIds) {
                const group = groups.find(item => String(item.id) === id);
                const response = await fetch('/api/groups/delete', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ id }),
                });

                if (!response.ok) {
                    throw new Error(`Could not delete group ${id}`);
                }

                if (Array.isArray(group?.chats)) {
                    for (const chatId of group.chats) {
                        await eventSource.emit(event_types.GROUP_CHAT_DELETED, chatId);
                    }
                }

                delete tag_map[id];
                deletedSelectedGroup ||= String(selected_group) === id;
            }
        } finally {
            if (deletedSelectedGroup) {
                await clearChat();
                resetSelectedGroup();
                resetChatState();
                await printMessages();
                $('#rm_button_selected_ch').children('h2').text('');
            }

            await runAfterSave(t`The character list could not be updated`, getCharacters); // SillyBunny: a group that was deleted is gone by now.
            this.browseState();
        }
    };

    /**
     * Request user input before concurrently handle deletion
     * requests.
     *
     * @returns {Promise<number>}
     */
    handleContextMenuDelete = () => {
        const entityIds = this.selectedCharacters;
        const isGroups = entityIds.some(id => typeof id === 'string');
        const popupContent = $(BulkEditOverlay.#getDeletePopupContentHtml(entityIds, isGroups));
        const checkbox = popupContent.find('#del_char_checkbox');
        // SillyBunny: names the response with a verb (confirmVerb).
        const promise = callGenericPopup(popupContent, POPUP_TYPE.CONFIRM, '', confirmVerb(t`Delete`, { destructive: true }))
            .then((accept) => {
                if (!accept) return;

                const deleteChats = checkbox.prop('checked') ?? false;

                const loaderHandle = loader.show({
                    slug: 'bulk-delete',
                    title: t`Bulk Delete`,
                    message: isGroups ? t`Deleting ${entityIds.length} group(s)…` : t`Deleting ${entityIds.length} character(s)…`,
                    toastMode: loader.ToastMode.STATIC,
                });
                const deleteRequest = isGroups
                    ? this.#deleteGroups(entityIds.filter(id => typeof id === 'string'))
                    : CharacterContextMenu.delete(entityIds.map(id => characters[id]?.avatar).filter(Boolean), deleteChats)
                        .then(() => this.browseState());
                return deleteRequest
                    .finally(() => loaderHandle.hide());
            });

        // At this moment the popup is already changed in the dom, but not yet closed/resolved. We build the avatar list here
        const entities = entityIds.map(getBulkEntity).filter(Boolean);
        buildAvatarList($('#bulk_delete_avatars_block'), entities);

        return promise;
    };

    /**
     * Attaches and opens the tag menu
     */
    handleContextMenuTag = () => {
        CharacterContextMenu.tag(this.selectedCharacters);
        this.browseState();
    };

    addStateChangeCallback = callback => this.stateChangeCallbacks.push(callback);

    /**
     * Clears internal character storage and
     * removes visual highlight.
     */
    clearSelectedCharacters = () => {
        document.querySelectorAll('#' + BulkEditOverlay.containerId + ' .' + BulkEditOverlay.selectedClass)
            .forEach(element => element.classList.remove(BulkEditOverlay.selectedClass));
        this.selectedCharacters.length = 0;
    };
}

export { BulkEditOverlayState, CharacterContextMenu, BulkEditOverlay };
