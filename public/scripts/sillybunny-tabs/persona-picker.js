import { t } from '../i18n.js';
import { personaSubtitle } from '../sillybunny-entity-subtitles.js';
import { createStatusPage } from '../sillybunny-editor/status-page.js';
import { getPersonaActiveAppendixIds, getPersonaAppendixList, setPersonaAppendicesActive, usePersona } from '../personas.js';
import { PERSONA_APPENDICES_DEFAULT_SCOPE_KEY, PERSONA_APPENDICES_SELECTIONS_KEY } from '../sillybunny-conversation/constants.js';

const LEGACY_APPENDICES_METADATA_KEY = 'persona_appendices';

function quoteSlashCommandArgument(value) {
    return `"${String(value ?? '').replace(/(["\\])/g, '\\$1')}"`;
}

/**
 * The active Scenario Notes of a persona in the list, read without writing to its descriptor. The normaliser of
 * `personas.js` stores ids, trims names and prunes selections, and it would run for every listed persona on each open of
 * the picker, so those edits would reach disk with the next unrelated save. A note without an id gets `appendix-<index>`
 * here and is never stored, because Conversation Mode derives another id for it from the name.
 * @param {any} context
 * @param {string} avatarId
 * @returns {{ id: string, name: string }[]}
 */
function readActiveNotesWithoutWriting(context, avatarId) {
    const descriptor = context?.powerUserSettings?.persona_descriptions?.[avatarId];
    const notes = (Array.isArray(descriptor?.appendices) ? descriptor.appendices : []).map((note, index) => ({
        id: String(note?.id || '').trim() || `appendix-${index}`,
        name: String(note?.name || '').trim() || `Scenario Note ${index + 1}`,
    }));
    const scopeKey = String(context?.groupId || context?.characters?.[context?.characterId]?.avatar || PERSONA_APPENDICES_DEFAULT_SCOPE_KEY);
    const stored = descriptor?.[PERSONA_APPENDICES_SELECTIONS_KEY];
    const selections = Array.isArray(stored) ? { [PERSONA_APPENDICES_DEFAULT_SCOPE_KEY]: stored } : (stored && typeof stored === 'object' ? stored : {});
    const legacy = context?.chatMetadata?.[LEGACY_APPENDICES_METADATA_KEY]?.[avatarId];
    const ids = Array.isArray(selections[scopeKey]) ? selections[scopeKey] : (Array.isArray(legacy) ? legacy : []);
    const active = new Set(ids.filter(id => id != null).map(id => String(id).trim()).filter(Boolean));
    return notes.filter(note => active.has(note.id));
}

/**
 * The persona menu above the bubble of the bottom chat bar. The shell loads this module when the bubble is first used.
 * @param {object} deps
 * @param {(tagName: string, options?: object) => HTMLElement} deps.createElement
 * @param {() => { context: any, personas: Record<string, string>, currentAvatarId: string }} deps.getSelection
 * @param {() => void} deps.updateBubble
 */
export function createPersonaPickerController({ createElement, getSelection, updateBubble }) {
    let escapeOutsideListener = null;

    function detachEscapeOutsideListener() {
        if (!escapeOutsideListener) {
            return;
        }
        document.removeEventListener('keydown', escapeOutsideListener, true);
        escapeOutsideListener = null;
    }

    function toggle() {
        const existing = document.getElementById('sb-persona-picker');
        if (existing) {
            close({ restoreFocus: true });
            return;
        }

        openPicker();
    }

    function openPicker({ focus = true, place = null } = {}) {
        const { context, personas, currentAvatarId } = getSelection();
        if (!context) return;

        const personaDescriptions = context?.powerUserSettings?.persona_descriptions ?? {};
        const picker = createElement('div', {
            id: 'sb-persona-picker',
            attrs: {
                role: 'dialog',
                'aria-label': 'Switch Persona',
            },
        });
        const optionsList = createElement('div', {
            className: 'sb-persona-options',
            attrs: {
                role: 'listbox',
                'aria-label': 'Choose Persona',
            },
        });
        picker.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                close({ restoreFocus: true });
            }
        });

        const keys = Object.keys(personas).filter(avatarId => {
            const name = personas[avatarId];
            // Skip auto-created unnamed entries; always show the active persona
            const isActive = avatarId === currentAvatarId;
            return isActive || (name && name !== '[Unnamed Persona]');
        });

        if (!keys.length) {
            const empty = createElement('div', { className: 'sb-persona-option-empty' });
            empty.append(createStatusPage({ state: 'empty', icon: 'user', title: t`No Personas`, description: t`Open Characters ▸ Persona to create one`, compact: true }).element);
            optionsList.appendChild(empty);
        } else {
            for (const avatarId of keys) {
                const name = personas[avatarId] || avatarId;
                const title = personaSubtitle(personaDescriptions[avatarId]);
                const isActive = avatarId === currentAvatarId;
                addPersonaOption(optionsList, avatarId, name, title, isActive, context);
            }
        }

        picker.appendChild(optionsList);
        renderPersonaPickerAppendixControls(picker, context, currentAvatarId);

        const bubble = document.getElementById('sb-persona-bubble');
        if (bubble instanceof HTMLElement) {
            detachEscapeOutsideListener();
            document.body.appendChild(picker);
            positionPersonaPicker(picker, bubble, place);
            // The picker's own key handlers sit on it; with the focus elsewhere (something moved it) Escape must still close it.
            escapeOutsideListener = event => {
                if (!picker.isConnected) {
                    detachEscapeOutsideListener();
                    return;
                }
                if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || picker.contains(/** @type {Node} */ (event.target))) return;
                event.preventDefault();
                event.stopPropagation();
                close({ restoreFocus: true });
            };
            document.addEventListener('keydown', escapeOutsideListener, true);
            if (focus) {
                const activeOption = picker.querySelector('.sb-persona-option.is-active');
                const firstOption = picker.querySelector('.sb-persona-option');
                const firstControl = picker.querySelector('button, input');
                (activeOption ?? firstOption ?? firstControl)?.focus({ preventScroll: true });
            }
        }
    }

    function refresh() {
        const existing = document.getElementById('sb-persona-picker');
        if (!existing) {
            return;
        }

        // The new picker starts where the old one stood: placed like a new one, it is hidden at the corner until the next frame.
        // An old picker that is still hidden has not been placed, so there is nothing to keep.
        const place = existing.style.visibility === 'hidden' ? null : { left: existing.style.left, top: existing.style.top };
        detachEscapeOutsideListener();
        existing.remove();
        openPicker({ focus: false, place });
    }

    function renderPersonaPickerAppendixControls(picker, context, avatarId) {
        if (!avatarId) {
            return;
        }

        const appendices = getPersonaAppendixList(avatarId);
        const personas = context?.powerUserSettings?.personas ?? {};
        const personaName = personas[avatarId] || avatarId;
        const activeIds = new Set(getPersonaActiveAppendixIds(avatarId));
        const section = createElement('section', {
            className: 'sb-persona-picker-appendices',
            attrs: { 'aria-label': `Scenario Notes for ${personaName}` },
        });
        const header = createElement('div', { className: 'sb-persona-picker-appendices-header' });
        const title = createElement('strong', { text: 'Use With Scenario Notes' });
        const manageButton = createElement('button', {
            className: 'sb-persona-picker-manage menu_button menu_button_icon',
            attrs: { type: 'button', title: 'Manage Scenario Notes' },
        });
        manageButton.innerHTML = '<i class="fa-solid fa-pen-to-square fa-fw" aria-hidden="true"></i><span>Manage</span>';
        manageButton.addEventListener('click', openPersonaAppendicesManager);
        header.append(title, manageButton);
        section.appendChild(header);

        if (!appendices.length) {
            const empty = createElement('p', { className: 'sb-persona-picker-appendices-empty sb-inline-hint', text: 'No Scenario Notes on this persona yet.' });
            section.appendChild(empty);
            picker.appendChild(section);
            return;
        }

        const controls = createElement('div', { className: 'sb-persona-picker-appendix-toggles' });
        for (const appendix of appendices) {
            const label = createElement('label', { className: 'sb-persona-picker-appendix-toggle' });
            const checkbox = createElement('input', {
                attrs: {
                    type: 'checkbox',
                    value: appendix.id,
                },
            });
            checkbox.checked = activeIds.has(appendix.id);
            checkbox.addEventListener('change', async () => {
                const nextIds = getPersonaActiveAppendixIds(avatarId).filter(id => id !== appendix.id);
                if (checkbox.checked) {
                    nextIds.push(appendix.id);
                }
                try {
                    await setPersonaAppendicesActive(avatarId, nextIds);
                    updateBubble();
                } catch (error) {
                    checkbox.checked = getPersonaActiveAppendixIds(avatarId).includes(appendix.id);
                    console.error('[SillyBunny] Failed to update persona scenario notes:', error);
                    globalThis.toastr?.error?.(String(error?.message || error));
                }
            });

            const labelText = createElement('span', { text: appendix.name });
            label.append(checkbox, labelText);
            controls.appendChild(label);
        }

        section.appendChild(controls);
        picker.appendChild(section);
    }

    async function openPersonaAppendicesManager() {
        const { currentAvatarId } = getSelection();
        close();
        try {
            // SillyBunny: bridge Manage directly to the active persona's notes
            const { openPersonaEditor } = await import('../sillybunny-persona-editor.js');
            await openPersonaEditor({ avatarId: currentAvatarId, section: 'notes' });
        } catch (error) {
            console.error('[SillyBunny] Failed to open Scenario Notes manager:', error);
            globalThis.toastr?.error?.(String(error?.message || error));
        }
    }

    /**
     * Places the picker above its bubble on the next frame, when its size is known. A new picker is hidden at the corner until
     * then; one that replaces a shown picker (`place`) keeps that picker's position and stays shown.
     * @param {HTMLElement} picker
     * @param {HTMLElement} bubble
     * @param {{ left: string, top: string } | null} [place]
     */
    function positionPersonaPicker(picker, bubble, place = null) {
        const bubbleRect = bubble.getBoundingClientRect();
        if (!place) {
            picker.style.visibility = 'hidden';
        }
        picker.style.left = place?.left || '0px';
        picker.style.top = place?.top || '0px';
        picker.style.right = 'auto';
        picker.style.bottom = 'auto';

        requestAnimationFrame(() => {
            if (!picker.isConnected) {
                return;
            }
            const pickerRect = picker.getBoundingClientRect();
            const viewportPadding = 8;
            const left = Math.min(
                Math.max(viewportPadding, bubbleRect.left),
                Math.max(viewportPadding, window.innerWidth - pickerRect.width - viewportPadding),
            );
            const top = Math.max(
                viewportPadding,
                bubbleRect.top - pickerRect.height - viewportPadding,
            );

            picker.style.left = `${Math.round(left)}px`;
            picker.style.top = `${Math.round(top)}px`;
            picker.style.visibility = '';
        });
    }

    function close({ restoreFocus = false } = {}) {
        detachEscapeOutsideListener();
        const picker = document.getElementById('sb-persona-picker');
        if (picker) {
            picker.remove();
        }

        if (restoreFocus) {
            document.getElementById('sb-persona-bubble')?.focus({ preventScroll: true });
        }
    }

    function focusPersonaOption(picker, offset) {
        const options = Array.from(picker.querySelectorAll('.sb-persona-option'));
        const currentIndex = options.indexOf(document.activeElement);
        const nextIndex = currentIndex === -1
            ? 0
            : (currentIndex + offset + options.length) % options.length;
        options[nextIndex]?.focus({ preventScroll: true });
    }

    async function selectPersonaOption(option, picker, avatarId, context) {
        picker.querySelectorAll('.sb-persona-option').forEach(element => {
            element.classList.toggle('is-active', element === option);
            element.setAttribute('aria-selected', String(element === option));
        });
        close();
        const execSlash = context?.executeSlashCommandsWithOptions;
        let switched = false;
        if (typeof execSlash === 'function') {
            try {
                await execSlash(`/persona-set ${quoteSlashCommandArgument(avatarId)}`);
                switched = true;
            } catch (error) {
                console.warn('[SillyBunny] Persona switch via slash command failed, falling back to the persona API.', error);
            }
        }

        if (!switched) {
            await usePersona(avatarId);
        }

        updateBubble();
        document.getElementById('sb-persona-bubble')?.focus({ preventScroll: true });
    }

    function addPersonaOption(picker, avatarId, name, title, isActive, context) {
        const option = createElement('button', {
            className: `sb-persona-option${isActive ? ' is-active' : ''}`,
            attrs: {
                type: 'button',
                role: 'option',
                'aria-selected': String(isActive),
            },
        });

        const img = createElement('img', {
            className: 'sb-persona-option-avatar',
            attrs: {
                src: `/User Avatars/${avatarId}`,
                alt: name,
                loading: 'lazy',
            },
        });
        img.addEventListener('error', () => { img.style.display = 'none'; });

        const label = createElement('span', { className: 'sb-persona-option-name' });
        label.textContent = name;
        const info = createElement('div', { className: 'sb-persona-option-info' });
        info.appendChild(label);

        if (title) {
            const desc = createElement('span', { className: 'sb-persona-option-description' });
            desc.textContent = title;
            info.appendChild(desc);
        }

        // The current persona is normalised at boot, so it reads like the controls and the bubble do.
        let activeAppendices;
        if (isActive) {
            const activeNoteIds = new Set(getPersonaActiveAppendixIds(avatarId));
            activeAppendices = getPersonaAppendixList(avatarId).filter(note => activeNoteIds.has(note.id));
        } else {
            activeAppendices = readActiveNotesWithoutWriting(context, avatarId);
        }
        if (activeAppendices.length) {
            const chips = createElement('span', { className: 'sb-persona-option-appendices' });
            for (const appendix of activeAppendices) {
                chips.appendChild(createElement('span', { className: 'sb-persona-appendix-chip', text: `+ ${appendix.name}` }));
            }
            info.appendChild(chips);
        }

        option.append(img, info);
        if (isActive) option.append(createElement('i', { className: 'fa-solid fa-check sb-persona-option-check', attrs: { 'aria-hidden': 'true' } }));

        option.addEventListener('click', () => { void selectPersonaOption(option, picker, avatarId, context); });
        option.addEventListener('keydown', event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
                event.preventDefault();
                focusPersonaOption(picker, 1);
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
                event.preventDefault();
                focusPersonaOption(picker, -1);
            } else if (event.key === 'Home') {
                event.preventDefault();
                picker.querySelector('.sb-persona-option')?.focus({ preventScroll: true });
            } else if (event.key === 'End') {
                event.preventDefault();
                Array.from(picker.querySelectorAll('.sb-persona-option')).at(-1)?.focus({ preventScroll: true });
            } else if (event.key === 'Escape') {
                event.preventDefault();
                close({ restoreFocus: true });
            }
        });

        picker.appendChild(option);
    }

    return { toggle, refresh, close };
}
