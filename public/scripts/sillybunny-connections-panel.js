/**
 * SillyBunny's Connections presentation adapter.
 *
 * Upstream owns the connection controls and their handlers. This module only moves those nodes into
 * preference groups and mirrors native selects with the shared picker rows. The legacy drawer stays
 * attached because select2 uses it as a dropdown parent.
 */

import { closeActionMenu, isActionMenuOpen, openActionMenu } from './sillybunny-action-menu.js';
import { createDirtyMark } from './sillybunny-editor/chrome.js';
import { loadListEditorStyles } from './sillybunny-editor/list-shell.js';
import { createButtonRow, createPrefGroup, createSwitchRow } from './sillybunny-editor/rows.js';
import { createProfileRow, createSelectRow } from './sillybunny-editor/select-row.js';
import { createToggleRow } from './sillybunny-editor/toggle-row.js';
import { t } from './i18n.js';
import { applyConnectionsFormPass, presentButtonRow } from './sillybunny-connections-form.js';
import { applyConnectionsGroups } from './sillybunny-connections-groups.js';
import { eventSource, event_types } from '../script.js';
import { animateIn, animateOut, MOTION_EASE_OUT_QUAD, MOTION_FAST, prefersReducedMotion } from './sillybunny-motion.js';

const SB_CONNECTIONS_PANEL_CLASS = 'sb-connections-panel';
const PROFILE_DIRTY_DESCRIPTION_ID = 'sb-connections-profile-dirty-description';

const SB_BACKENDS = Object.freeze([
    { id: 'chat', api: 'openai', sourceControl: '#chat_completion_source' },
    { id: 'text', api: 'textgenerationwebui', sourceControl: '#textgen_type' },
    { id: 'other', api: null, sourceControl: null },
]);

const SB_OTHER_BACKENDS = Object.freeze([
    { api: 'novel' },
    { api: 'koboldhorde' },
    { api: 'kobold' },
]);

const SB_PROVIDER_BLOCKS = Object.freeze([
    { api: 'openai', block: '#openai_api' },
    { api: 'textgenerationwebui', block: '#textgenerationwebui_api' },
    { api: 'novel', block: '#novel_api' },
    { api: 'koboldhorde', block: '#kobold_horde' },
    { api: 'kobold', block: '#kobold_api' },
]);

const SB_CONNECT_BUTTON_SELECTOR = '.api_button';

function apiForBackend(backendId) {
    return SB_BACKENDS.find(backend => backend.id === backendId)?.api ?? null;
}

function backendForApi(apiId) {
    return SB_BACKENDS.find(backend => backend.api === apiId)?.id ?? 'other';
}

function createHelpButton() {
    const help = document.createElement('a');
    help.className = 'sb-connections-help';
    help.href = 'https://docs.sillytavern.app/usage/core-concepts/connection-profiles';
    help.target = '_blank';
    help.rel = 'noreferrer';
    help.setAttribute('aria-label', t`Help`);
    help.title = t`Help`;
    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-circle-question';
    icon.setAttribute('aria-hidden', 'true');
    help.append(icon);
    return help;
}

/**
 * Mounts an unsaved-changes dot after the selected profile's name. It shows while Update would change the profile. The
 * dot stays mounted; only its subscription follows `activate()` and `deactivate()`, so a hidden panel costs no reads.
 * The trigger is a button, so its content is not read: the dot is hidden from assistive technology, and "Unsaved
 * Changes" is a description of the trigger that exists only while the dot shows. An id set on the trigger itself would
 * be lost, because the row rebuilds the trigger's `aria-describedby` from the select's on every `sync()`. The id goes
 * through the select's attribute instead.
 * @param {{ row: HTMLElement, sync: () => void }} profileRow The row from `createProfileRow()`
 * @param {HTMLSelectElement} select The native profile select the row mirrors
 * @param {(tagName: string, options?: object) => HTMLElement} createElement
 * @param {(listener: (state: { dirty: boolean, animate: boolean }) => void) => (() => void)} subscribeProfileDirtyState
 * @returns {{ activate: () => void, deactivate: () => void, destroy: () => void }}
 */
function mountProfileDirtyMark(profileRow, select, createElement, subscribeProfileDirtyState) {
    const mark = createDirtyMark('sb-connections-profile-dirty');
    // The mark is a named live region by default. The description carries the name here, so the dot must add nothing.
    for (const name of ['role', 'aria-live', 'aria-label']) mark.removeAttribute(name);
    mark.setAttribute('aria-hidden', 'true');
    const description = createElement('span', { attrs: { id: PROFILE_DIRTY_DESCRIPTION_ID } });
    // A hidden element is still read when `aria-describedby` points at it, so the text is only there while dirty.
    description.hidden = true;
    profileRow.row.querySelector('.ds-select-row__value')?.after(mark);
    profileRow.row.append(description);

    const setDescribed = dirty => {
        const ids = (select.getAttribute('aria-describedby') ?? '').split(/\s+/)
            .filter(id => id && id !== PROFILE_DIRTY_DESCRIPTION_ID);
        if (dirty) ids.unshift(PROFILE_DIRTY_DESCRIPTION_ID);
        description.textContent = dirty ? t`Unsaved Changes` : '';
        if (ids.length) select.setAttribute('aria-describedby', ids.join(' '));
        else select.removeAttribute('aria-describedby');
        profileRow.sync();
    };
    let shown = false;
    const show = (dirty, animate) => {
        if (dirty === shown) return;
        shown = dirty;
        setDescribed(dirty);
        if (dirty) {
            mark.hidden = false;
            if (animate && !prefersReducedMotion()) {
                animateIn(mark,
                    [{ opacity: 0, transform: 'scale(0.7)' }, { opacity: 1, transform: 'none' }],
                    { duration: MOTION_FAST, easing: MOTION_EASE_OUT_QUAD },
                );
            }
        } else if (!animate || prefersReducedMotion()) {
            mark.hidden = true;
        } else {
            animateOut(mark, [{ opacity: 1 }, { opacity: 0 }], () => { mark.hidden = true; },
                { duration: MOTION_FAST, easing: MOTION_EASE_OUT_QUAD });
        }
    };
    /** @type {(() => void) | null} */
    let unsubscribe = null;
    const deactivate = () => {
        unsubscribe?.();
        unsubscribe = null;
    };

    return {
        activate: () => {
            unsubscribe ??= subscribeProfileDirtyState(({ dirty, animate }) => show(dirty, animate));
        },
        deactivate,
        destroy: () => {
            deactivate();
            if (shown) setDescribed(false);
            mark.remove();
            description.remove();
        },
    };
}

/**
 * Creates the Connections view over upstream's existing nodes.
 * @param {object} deps
 * @param {(tagName: string, options?: object) => HTMLElement} deps.createElement
 * @param {() => string} deps.getActiveApi
 * @param {(apiId: string) => void} deps.applyPanelApiVisibility
 * @param {(listener: (state: { dirty: boolean, animate: boolean }) => void) => (() => void)} [deps.subscribeProfileDirtyState]
 *     Reports whether Update would change the selected profile. It is passed in so that this module imports no extension code.
 * @param {(nextId: string) => Promise<boolean>} [deps.confirmProfileSwitch]
 *     Asks whether a switch to another saved profile may discard unsaved changes. Passed in for the same reason.
 * @param {(targetBackend: string) => Promise<void>} [deps.captureProfileEdits]
 *     Keeps the selected profile's unsaved edits before the user changes the Backend Type by hand. Passed in for the same reason.
 * @returns {object}
 */
export function createConnectionsPanel({ createElement, getActiveApi, applyPanelApiVisibility, deferMount = false, subscribeProfileDirtyState = () => () => {}, confirmProfileSwitch = async () => true, captureProfileEdits = async () => {} }) {
    const column = createElement('div', {
        className: `sb-shell-column ${SB_CONNECTIONS_PANEL_CLASS}`,
        attrs: { 'data-sb-presentation': 'manual', 'data-sb-connections-panel': '' },
    });
    const state = {
        backend: backendForApi(getActiveApi()),
        scaffolded: false,
        eventsBound: false,
        mounted: false,
        profileMounted: false,
        generalMounted: false,
        active: false,
        profileMark: null,
        otherSelect: null,
        moved: [],
        generated: [],
        controllers: [],
        legacyClasses: [],
        restorePresentation: [],
        attributeSnapshots: new WeakSet(),
        unlisten: [],
        sourceRows: new Map(),
        providerSlots: new Map(),
        providerGroups: [],
    };

    let profileGroup = null;
    let backendGroup = null;
    let generalGroup = null;
    let backendToggle = null;
    let backendSwitchToken = 0;

    function ensureScaffold() {
        if (state.scaffolded) return;
        state.backend = backendForApi(getActiveApi());
        profileGroup = createPrefGroup({
            title: t`Connection Profile`,
            subtitle: t`Setup all-in-one profiles that save all your settings in one go`,
            field: 'profile',
            headerSuffix: createHelpButton(),
        });
        profileGroup.section.classList.add('sb-connections-profile');

        backendGroup = createPrefGroup({
            title: t`Backend`,
            subtitle: t`Change the backend source and type here. Chat Completions is recommended by default`,
            field: 'backend',
        });
        backendGroup.section.classList.add('sb-connections-backend');
        generalGroup = createPrefGroup({ title: t`General`, subtitle: t`Settings that affect all connection types`, field: 'general' });

        const providerSlots = [];
        for (const provider of SB_PROVIDER_BLOCKS) {
            const slot = createElement('section', {
                className: 'sb-connections-provider',
                attrs: { 'data-sb-provider': provider.api },
            });
            slot.hidden = true;
            providerSlots.push(slot);
            state.providerSlots.set(provider.api, slot);
        }
        column.append(profileGroup.section, backendGroup.section, ...providerSlots, generalGroup.section);

        backendToggle = createToggleRow({
            label: t`Backend Type`,
            field: 'backend-type',
            fill: true,
            choices: [
                ['chat', t`Chat Completions`],
                ['text', t`Text Completions`],
                ['other', t`Other`],
            ],
            value: state.backend,
            onChange: next => selectBackend(next, { byHand: true }),
        });
        backendGroup.append(backendToggle);
        state.controllers.push(backendToggle);
        state.scaffolded = true;
    }

    function moveNode(node, destination) {
        if (!(node instanceof Node) || !(destination instanceof Node)) return;
        if (node instanceof Element) snapshotAttributes(node);
        state.moved.push({ node, parent: node.parentNode, next: node.nextSibling });
        destination.appendChild(node);
    }

    function restoreMoved() {
        for (const entry of state.moved.reverse()) {
            if (!entry.node.isConnected || !(entry.parent instanceof Node)) continue;
            if (entry.next instanceof Node && entry.next.parentNode === entry.parent) {
                entry.parent.insertBefore(entry.node, entry.next);
            } else {
                entry.parent.appendChild(entry.node);
            }
        }
        state.moved.length = 0;
    }

    function addLegacyClass(node, className) {
        if (!(node instanceof HTMLElement)) return;
        if (node.classList.contains(className)) return;
        snapshotAttributes(node);
        node.classList.add(className);
        state.legacyClasses.push({ node, className });
    }

    function recordPresentationAttribute(node, name) {
        const previous = node.getAttribute(name);
        state.restorePresentation.push(() => {
            if (previous === null) node.removeAttribute(name);
            else node.setAttribute(name, previous);
        });
    }

    function snapshotAttributes(node) {
        if (state.attributeSnapshots.has(node)) return;
        state.attributeSnapshots.add(node);
        const attributes = [...node.attributes].map(({ name, value }) => [name, value]);
        state.restorePresentation.push(() => {
            for (const { name } of [...node.attributes]) node.removeAttribute(name);
            for (const [name, value] of attributes) node.setAttribute(name, value);
        });
    }

    function setPresentationAttribute(node, name, value) {
        recordPresentationAttribute(node, name);
        node.setAttribute(name, value);
    }

    function applySelectValue(select, value) {
        if (!(select instanceof HTMLSelectElement) || select.value === value) {
            return false;
        }
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    }

    function applyApi(apiId) {
        const select = document.getElementById('main_api');
        if (!(select instanceof HTMLSelectElement)) return;
        if (select.value === apiId) {
            applyPanelApiVisibility(apiId);
            return;
        }
        if (!applySelectValue(select, apiId)) applyPanelApiVisibility(apiId);
    }

    function readSelectedProfileValue() {
        const select = document.getElementById('connection_profiles');
        return select instanceof HTMLSelectElement ? select.value : '';
    }

    /**
     * Changes the Backend Type. A change by hand keeps the selected profile's unsaved edits first, because with another Backend
     * Type live a read of the profile no longer shows them, so it applies after that read and returns its promise.
     * @param {string} backendId `chat`, `text` or `other`
     * @param {{ apiId?: string, byHand?: boolean }} [options] `apiId`: the backend to select. `byHand`: the user picked it.
     * @returns {Promise<void> | undefined}
     */
    function selectBackend(backendId, options = {}) {
        const token = ++backendSwitchToken;
        if (!options.byHand) {
            applyBackend(backendId, options);
            return undefined;
        }
        const profileBefore = readSelectedProfileValue();
        const apiBefore = getActiveApi();
        return Promise.resolve()
            .then(() => captureProfileEdits(backendId))
            .catch(error => console.warn('[SillyBunny] Could not keep the unsaved changes of the connection profile', error))
            .then(() => {
                if (token !== backendSwitchToken || !state.mounted) return;
                if (readSelectedProfileValue() !== profileBefore || getActiveApi() !== apiBefore) {
                    syncFromApi();
                    return;
                }
                applyBackend(backendId, options);
            });
    }

    function applyBackend(backendId, options) {
        const apiId = options.apiId ?? apiForBackend(backendId);
        if (apiId) {
            applyApi(apiId);
        } else {
            const current = getActiveApi();
            const fallback = SB_OTHER_BACKENDS.some(backend => backend.api === current)
                ? current
                : SB_OTHER_BACKENDS[0].api;
            applyApi(fallback);
        }
        syncFromApi();
    }

    function profileActionItems() {
        const actions = [
            ['update_connection_profile', t`Update`],
            ['reload_connection_profile', t`Reload`],
            ['create_connection_profile', t`New…`],
            ['edit_connection_profile', t`Edit…`],
            ['view_connection_profile', t`View Details`],
            ['toggle_profile_favorite', t`Favorite`],
            ['manage_profile_folders', t`Manage Folders…`],
            ['delete_connection_profile', t`Delete…`],
        ];
        const findAction = id => document.getElementById(id);
        const item = ([id, label]) => {
            const original = findAction(id);
            if (!(original instanceof HTMLElement)) return null;
            // An action that does not apply (no profile is selected) is left out, not drawn dimmed.
            const disabled = original.classList.contains('disabled')
                || original.hasAttribute('disabled')
                || original.getAttribute('aria-disabled') === 'true';
            if (disabled) return null;
            return {
                label,
                icon: original.querySelector('i')?.className,
                ...(id === 'toggle_profile_favorite' ? { checked: original.getAttribute('aria-pressed') === 'true' } : {}),
                ...(id.startsWith('delete_') ? { danger: true } : {}),
                onSelect: () => original.click(),
            };
        };
        const items = actions.map(item);
        return [
            { items: items.slice(0, 2).filter(Boolean) },
            { items: items.slice(2, 5).filter(Boolean) },
            { items: items.slice(5, 7).filter(Boolean) },
            { items: items.slice(7).filter(Boolean) },
        ];
    }

    function mountProfile(root) {
        if (state.profileMounted) return;
        const profileCard = root.querySelector(':scope > .wide100p');
        const profileSelect = profileCard?.querySelector('#connection_profiles');
        if (!(profileCard instanceof HTMLElement) || !(profileSelect instanceof HTMLSelectElement)) return;

        // The shell is still detached during its first mount: resolve children before adopting the card.
        const spinner = profileCard.querySelector('#connection_profile_spinner');
        const summary = profileCard.querySelector('#sb-connection-profile-sets');
        const legacy = createElement('div', { className: 'sb-connections-legacy' });
        state.generated.push(legacy);
        moveNode(profileCard, legacy);
        // Outside the box: a hidden node in front of the row would still give it a separator above.
        profileGroup.section.append(legacy);

        moveNode(profileSelect, profileGroup.group);
        if (spinner instanceof HTMLElement) moveNode(spinner, profileGroup.group);
        if (summary instanceof HTMLElement) {
            moveNode(summary, profileGroup.group);
            addLegacyClass(summary, 'ds-row-subtitle');
        }

        const profileRow = createProfileRow({
            select: profileSelect,
            label: t`Profile`,
            field: 'connection-profile',
            title: t`Connection Profile`,
            searchLabel: t`Search Profiles`,
            searchPlaceholder: t`Search profiles`,
            // Upstream writes the empty choice as `<None>`. The option, its value and `/profile <None>` keep that, and only the row
            // reads "None", dimmed like any empty choice.
            noneLabel: t`None`,
            mapItem: item => (item.value === '' ? { ...item, label: t`None` } : undefined),
            menuLabel: t`Profile Menu`,
            manage: { id: 'connection-profiles', label: t`Manage Profiles` },
            suffix: spinner ? [spinner] : [],
            // Only a pick of another saved profile asks. Picking the already-selected profile drops the pick so the row does not dispatch `change` and reload over unsaved edits; `<None>` keeps the live settings.
            confirmPick: next => next !== profileSelect.value && (next === '' || confirmProfileSwitch(next)),
            onMenu: menuButton => openActionMenu({
                trigger: menuButton,
                title: t`Connection Profile`,
                sections: profileActionItems(),
            }),
        });
        if (summary instanceof HTMLElement) {
            const text = profileRow.row.querySelector('.ds-row-text');
            text?.append(summary);
            profileRow.trigger.setAttribute('aria-describedby', summary.id);
        }
        profileGroup.append(profileRow);
        state.controllers.push(profileRow);
        state.profileMark = mountProfileDirtyMark(profileRow, profileSelect, createElement, subscribeProfileDirtyState);
        state.controllers.push(state.profileMark);
        if (state.active) state.profileMark.activate();
        // Controllers are destroyed in reverse, so this closes a still-open menu before its trigger goes.
        state.controllers.push({
            destroy: () => {
                if (isActionMenuOpen(profileRow.menuButton)) closeActionMenu({ animate: false });
            },
        });
        state.profileMounted = true;
    }

    function sourceLabel(select) {
        const heading = select.previousElementSibling;
        if (heading instanceof HTMLElement && heading.matches('h4')) addLegacyClass(heading, 'sb-connections-source-label');
    }

    function createOtherSelect() {
        const select = document.createElement('select');
        select.className = 'sb-connections-other-source';
        const labels = { novel: t`NovelAI`, koboldhorde: t`AI Horde`, kobold: t`KoboldAI Classic` };
        for (const backend of SB_OTHER_BACKENDS) {
            const option = document.createElement('option');
            option.value = backend.api;
            option.textContent = labels[backend.api];
            select.append(option);
        }
        const active = getActiveApi();
        select.value = SB_OTHER_BACKENDS.some(backend => backend.api === active) ? active : SB_OTHER_BACKENDS[0].api;
        return select;
    }

    function mountSourceRows() {
        for (const backend of SB_BACKENDS) {
            if (state.sourceRows.has(backend.id)) continue;
            const select = backend.sourceControl ? column.querySelector(backend.sourceControl) : createOtherSelect();
            if (!(select instanceof HTMLSelectElement)) continue;
            if (backend.sourceControl) {
                sourceLabel(select);
                moveNode(select, backendGroup.group);
            } else {
                state.otherSelect = select;
            }
            const row = createSelectRow({
                select,
                label: t`Source`,
                field: `source-${backend.id}`,
                title: t`Source`,
                searchLabel: t`Search Sources`,
                searchPlaceholder: t`Search sources`,
                onChange: backend.id === 'other'
                    ? value => {
                        applyApi(value);
                        syncFromApi();
                    }
                    : undefined,
            });
            row.row.dataset.sbBackendSource = backend.id;
            backendGroup.append(row);
            state.sourceRows.set(backend.id, row);
            state.controllers.push(row);
        }
    }

    function updateSourceRows() {
        for (const [backendId, row] of state.sourceRows) row.setVisible(backendId === state.backend);
        // The box ends its last row without a separator, so the row that shows must also be the last child.
        const shown = state.sourceRows.get(state.backend);
        if (shown && backendGroup.group.lastElementChild !== shown.row) backendGroup.group.append(shown.row);
        const active = getActiveApi();
        if (state.otherSelect && SB_OTHER_BACKENDS.some(backend => backend.api === active)) {
            state.otherSelect.value = active;
            state.sourceRows.get('other')?.sync();
        }
    }

    function updateProviderSlots() {
        const active = getActiveApi();
        for (const [providerApi, slot] of state.providerSlots) slot.hidden = providerApi !== active;
    }

    /** The status line and its buttons as one row: the status is the title, and Connect and Test Message trail. */
    function presentStatusRow(row) {
        const status = row.querySelector(':scope > .online_status');
        if (!(status instanceof HTMLElement)) return;
        snapshotAttributes(row);
        row.classList.remove('flex-container', 'flex');
        addLegacyClass(row, 'ds-row');
        const text = createElement('span', { className: 'ds-row-text' });
        state.generated.push(text);
        const title = status.querySelector('.online_status_text');
        if (title) addLegacyClass(title, 'ds-row-label');
        moveNode(status, text);
        row.prepend(text);
        const buttons = [...row.querySelectorAll(':scope > :is(.api_button, .api_loading, #test_api_button)')];
        if (!buttons.length) return;
        const suffix = createElement('span', { className: 'ds-row-suffix' });
        state.generated.push(suffix);
        for (const button of buttons) moveNode(button, suffix);
        row.append(suffix);
    }

    function liftConnectRow(slot) {
        const status = slot.querySelector('.online_status');
        if (!(status instanceof HTMLElement)) return null;
        if (slot.dataset.sbProvider === 'koboldhorde') {
            const statusRow = createElement('div', {
                className: 'sb-connections-connect sb-connections-status-row',
                attrs: { role: 'group', 'aria-label': t`Status` },
            });
            const form = status.parentElement;
            form?.prepend(statusRow);
            moveNode(status, statusRow);
            state.generated.push(statusRow);
            presentStatusRow(statusRow);
            return statusRow;
        }
        const button = slot.querySelector(SB_CONNECT_BUTTON_SELECTOR);
        const row = button?.closest('.flex-container');
        if (!(row instanceof HTMLElement)) return null;

        addLegacyClass(row, 'sb-connections-connect');
        addLegacyClass(row, 'sb-connections-status-row');
        setPresentationAttribute(row, 'role', 'group');
        setPresentationAttribute(row, 'aria-label', t`Status`);
        const parent = row.parentElement;
        if (parent && row.previousElementSibling) {
            moveNode(row, parent);
            parent.prepend(row);
        }

        if (!row.contains(status)) moveNode(status, row);
        row.prepend(status);
        row.querySelectorAll('.api_button, .api_loading').forEach(control => {
            addLegacyClass(control, 'suggested-action');
            addLegacyClass(control, 'menu_button_primary');
        });
        presentStatusRow(row);
        return row;
    }

    function moveSecondaryStatusControls(row) {
        const controls = [...row.querySelectorAll('.openrouter_authorize, #customize_additional_parameters')];
        if (!controls.length || !(row.parentElement instanceof HTMLElement)) return;
        // One group per control: the regrouping places Authorize under the text that mentions it, and Parameters stays where it is.
        let after = row;
        for (const control of controls) {
            const extras = document.createElement('div');
            extras.className = 'flex-container sb-connections-status-extra';
            extras.setAttribute('role', 'group');
            extras.setAttribute('aria-label', t`Status`);
            moveNode(control, extras);
            const summary = control.id === 'customize_additional_parameters' && row.parentElement.querySelector('#additional_parameters_summary');
            if (summary) moveNode(summary, extras);
            presentButtonRow(control, { moveNode, snapshotAttributes, addLegacyClass, generated: state.generated, controllers: state.controllers });
            row.parentElement.insertBefore(extras, after.nextSibling);
            state.generated.push(extras);
            after = extras;
        }
    }

    function wrapProviderContent(slot) {
        const block = [...slot.children].find(child => child.matches('[id$="_api"], #kobold_horde'));
        if (!(block instanceof HTMLElement) || block.querySelector(':scope > .sb-connections-provider-body')) return;
        const children = Array.from(block.children);
        if (!children.length) return;
        const wrapper = document.createElement('div');
        wrapper.className = 'sb-connections-provider-body';
        state.generated.push(wrapper);
        for (const child of children) {
            if (child.classList.contains('sb-connections-connect')) {
                const connectSlot = document.createElement('div');
                connectSlot.className = 'sb-connections-connect-slot';
                state.generated.push(connectSlot);
                moveNode(child, connectSlot);
                wrapper.append(connectSlot);
                continue;
            }
            moveNode(child, wrapper);
        }
        block.append(wrapper);
    }

    function mountProviders(root) {
        for (const provider of SB_PROVIDER_BLOCKS) {
            const slot = state.providerSlots.get(provider.api);
            const block = root.querySelector(provider.block);
            if (!(slot instanceof HTMLElement) || !(block instanceof HTMLElement) || slot.contains(block)) continue;
            recordPresentationAttribute(block, 'style');
            block.style.removeProperty('display');
            moveNode(block, slot);
            const row = liftConnectRow(slot);
            if (row) moveSecondaryStatusControls(row);
            wrapProviderContent(slot);
            applyConnectionsFormPass(block, {
                moveNode, addLegacyClass, snapshotAttributes,
                controllers: state.controllers, generated: state.generated, t,
            });
            state.providerGroups.push(applyConnectionsGroups(block, {
                moveNode, addLegacyClass, snapshotAttributes,
                controllers: state.controllers, generated: state.generated, t,
            }));
        }
    }

    function mountGeneralControls(root) {
        if (state.generalMounted) return;
        const input = document.getElementById('auto-connect-checkbox');
        const viewSecrets = document.getElementById('viewSecrets');
        const footer = root.querySelector(':scope > .flex-container.alignitemscenter.spaceBetween.wide100p');
        if (!(input instanceof HTMLInputElement) || !(viewSecrets instanceof HTMLElement)) return;
        if (footer instanceof HTMLElement) addLegacyClass(footer, 'sb-connections-legacy');

        const label = t`Auto-connect to Last Server`;
        const subtitle = t`Connect to the last used server when SillyBunny opens`;
        moveNode(input, generalGroup.group);
        const inputClass = input.getAttribute('class');
        const inputRole = input.getAttribute('role');
        const inputDescription = input.getAttribute('aria-describedby');
        state.restorePresentation.push(() => {
            for (const [name, previous] of [['class', inputClass], ['role', inputRole], ['aria-describedby', inputDescription]]) {
                if (previous === null) input.removeAttribute(name);
                else input.setAttribute(name, previous);
            }
        });
        const switchRow = createSwitchRow({
            input,
            label,
            subtitle,
            field: 'auto-connect',
        });
        const originalViewSecrets = viewSecrets;
        const buttonRow = createButtonRow({
            label: t`View Hidden API Keys`,
            field: 'view-hidden-api-keys',
            arrow: true,
            onActivate: () => originalViewSecrets.click(),
        });
        generalGroup.append(switchRow, buttonRow);
        state.controllers.push(switchRow, buttonRow);
        state.generalMounted = true;
    }

    function mount({ syncSlots = true } = {}) {
        const root = document.getElementById('rm_api_block');
        if (!(root instanceof HTMLElement)) return false;
        ensureScaffold();
        loadListEditorStyles();
        mountProfile(root);
        mountProviders(root);
        mountSourceRows();
        mountGeneralControls(root);
        state.mounted = true;
        if (syncSlots) {
            updateProviderSlots();
            updateSourceRows();
        }
        observeUpstreamMarkup();
        if (!state.eventsBound) {
            state.eventsBound = true;
            bindEvents();
        }
        return true;
    }

    function syncFromApi() {
        ensureScaffold();
        mount({ syncSlots: false });
        const active = getActiveApi();
        state.backend = backendForApi(active);
        backendToggle?.setValue(state.backend);
        updateProviderSlots();
        updateSourceRows();
        applyPanelApiVisibility(active);
        for (const groups of state.providerGroups) groups?.sync();
    }

    function observeUpstreamMarkup() {
        const root = document.getElementById('rm_api_block');
        if (!(root instanceof HTMLElement) || root.dataset.sbConnectionsObserved === 'true') return;
        root.dataset.sbConnectionsObserved = 'true';
        const observer = new MutationObserver(() => mount());
        observer.observe(root, { childList: true });
        state.unlisten.push(() => {
            observer.disconnect();
            delete root.dataset.sbConnectionsObserved;
        });
    }

    function bindEvents() {
        for (const id of ['chat_completion_source', 'textgen_type']) {
            const select = column.querySelector(`#${id}`);
            const handler = () => { for (const groups of state.providerGroups) groups?.sync(); };
            if (globalThis.jQuery) {
                globalThis.jQuery(select).on('change.sbConnectionsGroups', handler);
                state.unlisten.push(() => globalThis.jQuery(select).off('change.sbConnectionsGroups', handler));
            } else if (select) {
                select.addEventListener('change', handler);
                state.unlisten.push(() => select.removeEventListener('change', handler));
            }
        }
        if (!eventSource?.on || !event_types?.MAIN_API_CHANGED) return;
        const name = event_types.MAIN_API_CHANGED;
        const handler = () => {
            backendSwitchToken += 1;
            syncFromApi();
        };
        eventSource.on(name, handler);
        state.unlisten.push(() => eventSource.off?.(name, handler));
    }

    if (!deferMount) {
        syncFromApi();
    }

    return {
        column,
        onActivate: () => syncFromApi(),
        syncFromApi,
        selectBackend,
        /** The unsaved-changes mark reads live settings only while active. */
        setActive: active => {
            state.active = Boolean(active);
            if (state.active) state.profileMark?.activate();
            else state.profileMark?.deactivate();
        },
        teardown: () => {
            backendSwitchToken += 1;
            const selects = [...column.querySelectorAll('.ds-select-row select')];
            for (const remove of state.unlisten.splice(0)) remove();
            restoreMoved();
            for (const select of selects) {
                const container = globalThis.jQuery?.(select).data('select2')?.$container?.[0];
                if (select.isConnected && container) select.after(container);
            }
            for (const controller of state.controllers.splice(0).reverse()) controller.destroy?.();
            for (const restore of state.restorePresentation.splice(0).reverse()) restore();
            for (const node of state.generated.splice(0).reverse()) node.remove();
            for (const { node, className } of state.legacyClasses.splice(0).reverse()) node.classList.remove(className);
            state.sourceRows.clear();
            state.providerSlots.clear();
            state.providerGroups.length = 0;
            state.otherSelect = null;
            column.replaceChildren();
            profileGroup = null;
            backendGroup = null;
            generalGroup = null;
            backendToggle = null;
            state.scaffolded = false;
            state.eventsBound = false;
            state.mounted = false;
            state.profileMounted = false;
            state.generalMounted = false;
            state.profileMark = null;
        },
        getBackend: () => state.mounted ? state.backend : backendForApi(getActiveApi()),
        isMounted: () => state.mounted,
    };
}

const SB_CONNECTIONS_MODEL_SELECTORS = Object.freeze([
    '#mancer_model',
    '#model_togetherai_select',
    '#ollama_model',
    '#tabby_model',
    '#llamacpp_model',
    '#model_infermaticai_select',
    '#model_dreamgen_select',
    '#openrouter_model',
    '#vllm_model',
    '#aphrodite_model',
]);

function injectModelFilterInput($select) {
    if (!$select.length || $select[0].closest('.ds-select-row') || $select.prev('.sb-model-filter').length) {
        return;
    }

    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'sb-model-filter text_pole';
    input.placeholder = 'Filter models…';

    const allOptions = Array.from($select[0].options).map(opt => ({
        value: opt.value,
        text: opt.textContent,
        selected: opt.selected,
    }));

    input.addEventListener('input', () => {
        const query = input.value.toLowerCase().trim();
        const select = $select[0];
        const currentValue = select.value;

        select.innerHTML = '';
        for (const opt of allOptions) {
            if (!query || opt.text.toLowerCase().includes(query) || opt.value.toLowerCase().includes(query)) {
                const option = document.createElement('option');
                option.value = opt.value;
                option.textContent = opt.text;
                option.selected = opt.value === currentValue;
                select.appendChild(option);
            }
        }
    });

    $select.before(input);
}

/**
 * Re-anchors desktop Select2 model pickers into the Connections panel after DOM reparenting,
 * or destroys Select2 on mobile and attaches native filter inputs outside shared picker rows.
 */
export function reinitConnectionsSelect2({ isMobileViewport = false } = {}) {
    const jq = globalThis.jQuery;
    if (typeof jq !== 'function') {
        return;
    }

    if (isMobileViewport) {
        // Select2 menus break on iOS Safari, so mobile uses native selects with filter inputs.
        for (const selector of SB_CONNECTIONS_MODEL_SELECTORS) {
            const $el = jq(selector);
            if ($el.length && $el.data('select2')) {
                try {
                    $el.select2('destroy');
                } catch {
                    // Ignore uninitialized or detached Select2 widgets.
                }
            }
            injectModelFilterInput($el);
        }
        return;
    }

    // SillyBunny: the API controls live in the Connections panel, not in `#rm_api_block`; the
    // block is the fallback before the panel is built.
    const apiDropdownParent = jq('.sb-connections-panel').length ? jq('.sb-connections-panel') : jq('#rm_api_block');
    const select2Defaults = {
        dropdownParent: apiDropdownParent.length ? apiDropdownParent : jq(document.body),
        minimumResultsForSearch: 0,
    };
    const allSelectors = [
        ...SB_CONNECTIONS_MODEL_SELECTORS,
        '.openrouter_quantizations',
        '.openrouter_providers',
        '#nanogpt_allowed_providers',
        '#nanogpt_ignored_providers',
    ];
    // SillyBunny: API pickers are initialised before the Connections panel exists, so their stored
    // `dropdownParent` is the emptied 1px `#rm_api_block`, which clips every menu. The panel parent
    // must win over the stored config, including openai.js model selects outside `allSelectors`.
    const panelSelects = apiDropdownParent.length
        ? apiDropdownParent.find('select').filter((_, el) => {
            const parent = jq(el).data('select2')?.options.get('dropdownParent')?.[0];
            return Boolean(parent) && parent !== apiDropdownParent[0];
        }).toArray()
        : [];
    const targets = new Set([...allSelectors.flatMap(selector => jq(selector).toArray()), ...panelSelects]);
    for (const el of targets) {
        const $el = jq(el);
        if ($el.data('select2')) {
            try {
                const config = $el.data('select2').options.options;
                $el.select2('destroy');
                $el.select2({ ...select2Defaults, ...config, dropdownParent: select2Defaults.dropdownParent });
            } catch {
                // Element may not have been initialized yet.
            }
        }
    }
}
