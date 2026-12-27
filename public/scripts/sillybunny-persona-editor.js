import { eventSource, event_types } from './events.js';
import { t } from './i18n.js';
import { getPersonaRecord } from './personas.js';
import { LAYOUT_MOBILE_QUERY } from './sillybunny-editor/breakpoints.js';
import { isListEditorCollapsed } from './sillybunny-editor/list-shell.js';
import { confirmActiveEditorLeave, confirmEditorLeave, registerEditorNavigation } from './sillybunny-editor/navigation.js';
import { objectNavigation } from './sillybunny-editor/object-navigation.js';
import { focusAutoTarget } from './sillybunny-editor/touch-focus.js';
import { subscribe as subscribeFolders } from './sillybunny-folders.js';
import { mountPersonaDetail } from './sillybunny-persona-detail.js';
import { registerPersonaView } from './sillybunny-persona-views.js';

const OPEN_TIMEOUT_MS = 5000;
const mountedEditors = new WeakMap();
/** @type {Set<{ isOpen: () => boolean, hasDetail: () => boolean, currentAvatarId: () => string|null, close: () => void }>} */
const activeEditors = new Set();

/**
 * Mounts the persona page of the Editor tab, which shows one persona, or a new one, at a time.
 * @param {HTMLElement} host
 */
export function mountPersonaEditor(host) {
    if (!(host instanceof HTMLElement)) throw new TypeError('The persona editor needs a host element.');
    if (mountedEditors.has(host)) return mountedEditors.get(host);

    const root = document.createElement('section');
    root.className = 'sb-list-editor sb-persona-editor';
    root.setAttribute('aria-label', t`Persona Editor`);
    root.dataset.open = 'true';
    root.dataset.collapsed = 'false';
    const pane = document.createElement('div');
    pane.className = 'sb-list-editor__detail sb-persona-detail';
    root.append(pane);
    host.replaceChildren(root);

    let detail = null;
    /** @type {{ kind: 'persona-editor'|'persona-create', id?: string }|null} */
    let location = null;

    const isOpen = () => Boolean(detail) && !host.hidden && host.getClientRects().length > 0;

    // The property bar gives way to its summary at the width at which the other editors stack their panes.
    const observer = new ResizeObserver(([entry]) => {
        const width = entry.contentRect.width;
        if (!width) return;
        root.dataset.collapsed = String(isListEditorCollapsed({ viewportMobile: matchMedia(LAYOUT_MOBILE_QUERY).matches, width }));
    });
    observer.observe(root);

    function close() {
        const closing = detail;
        if (!closing) return;
        detail = null;
        location = null;
        delete root.dataset.personaAvatarId;
        closing.destroy({ keepDraft: closing.isDirty() });
        globalThis.SillyBunnyShell?.releasePersonaEditor?.();
    }

    const registration = {
        session: {
            isOpen: () => Boolean(detail),
            isDirty: () => detail?.isDirty() ?? false,
            save: () => detail?.save() ?? true,
            discard: () => detail?.discard(),
            // The page of the persona keeps its own draft timer and saves the draft when the browser hides the page.
            flushDraft: () => {},
        },
        isActive: isOpen,
        close: () => { void leave(); },
        // The page handles Escape itself, because its properties dialog takes the key first.
        escape: false,
    };

    /** Back: to the page that opened the persona, or else to its row in the list of personas. */
    async function leave() {
        const { id: avatarId } = location;
        await objectNavigation.back({
            current: location,
            fallback: async () => {
                if (!await confirmEditorLeave(registration)) return;
                const list = await globalThis.SillyBunnyShell.openTab('characters', 'persona');
                if (list && avatarId) await list.reveal(avatarId);
            },
        });
        if (!isOpen()) close();
    }

    function render(avatarId) {
        const previous = detail;
        detail = null;
        previous?.destroy({ keepDraft: previous.isDirty() });
        location = avatarId ? { kind: 'persona-editor', id: avatarId } : { kind: 'persona-create' };
        if (avatarId) root.dataset.personaAvatarId = avatarId;
        else delete root.dataset.personaAvatarId;
        detail = mountPersonaDetail({
            host: pane,
            avatarId,
            mode: avatarId ? 'edit' : 'create',
            requestClose: () => { void leave(); },
            onSaved: ({ avatarId: savedId }) => {
                location = { kind: 'persona-editor', id: savedId };
                root.dataset.personaAvatarId = savedId;
            },
        });
        focusAutoTarget(detail.focusTarget(), { fallback: pane.querySelector('button:not(:disabled)') });
    }

    /**
     * @param {object} [request]
     * @param {string|null} [request.avatarId] The persona to edit; without one the page makes a new persona.
     * @param {string} [request.section] The section to scroll to.
     * @param {() => boolean} [request.isCurrent] False once a newer request has taken over.
     * @returns {Promise<boolean>} False when the persona is gone or the user stays with unsaved changes.
     */
    async function open({ avatarId = null, section, isCurrent = () => true } = {}) {
        if (avatarId && !getPersonaRecord(avatarId)) return false;
        const isShown = detail && (location.id ?? null) === avatarId;
        if (!isShown) {
            if (!await confirmEditorLeave(registration) || !isCurrent()) return false;
            render(avatarId);
        }
        if (section) detail.scrollToSection(section);
        return true;
    }

    const unregisterNavigation = registerEditorNavigation(registration);
    const unregisterView = registerPersonaView({
        isOpen,
        refresh(change, avatarId) {
            if (!detail) return;
            if (!isOpen() && location.id && !getPersonaRecord(location.id)) {
                close();
                return;
            }
            detail.refresh(change === 'list' ? 'avatar' : change, avatarId);
        },
    });
    const unsubscribeFolders = subscribeFolders(({ scope }) => {
        if (!scope || scope === 'personas') detail?.refresh('folders');
    });
    // A chat change closes the persona only after the user has left it, whereas opening a character or group editor claims the Editor tab immediately.
    const onChatChanged = () => { if (!isOpen()) close(); };
    const onEntityEditorActive = () => { close(); };
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    window.addEventListener('sb:entity-editor-active', onEntityEditorActive);

    const controller = {
        open,
        close,
        isOpen,
        hasDetail: () => Boolean(detail),
        currentAvatarId: () => location?.id ?? null,
        destroy() {
            close();
            activeEditors.delete(controller);
            observer.disconnect();
            unregisterNavigation();
            unregisterView();
            unsubscribeFolders();
            eventSource.removeListener(event_types.CHAT_CHANGED, onChatChanged);
            window.removeEventListener('sb:entity-editor-active', onEntityEditorActive);
            root.remove();
            mountedEditors.delete(host);
        },
    };
    mountedEditors.set(host, controller);
    activeEditors.add(controller);
    return controller;
}

/**
 * Opens a persona, or a new one without `avatarId`, in the Editor tab.
 * @param {{ avatarId?: string|null, section?: string, isCurrent?: () => boolean }} [request]
 * @returns {Promise<boolean>} Whether it is open now.
 */
export async function openPersonaEditor({ avatarId = null, section, isCurrent = () => true } = {}) {
    if (!isCurrent()) return false;
    if (avatarId && !getPersonaRecord(avatarId)) return false;
    const alreadyShowing = [...activeEditors].some(editor => editor.isOpen() && editor.currentAvatarId() === avatarId);
    if (!alreadyShowing && (!await confirmActiveEditorLeave() || !isCurrent())) return false;
    const showPage = globalThis.SillyBunnyShell?.showPersonaEditor;
    if (!showPage) throw new Error('The Characters shell is not ready.');
    let timer;
    const expired = new Promise(resolve => { timer = setTimeout(resolve, OPEN_TIMEOUT_MS, false); });
    const hasOpenDetail = () => [...activeEditors].some(editor => editor.hasDetail());
    try {
        let page;
        try {
            page = await Promise.race([showPage(), expired]);
        } catch (error) {
            if (isCurrent() && !hasOpenDetail()) globalThis.SillyBunnyShell?.releasePersonaEditor?.();
            throw error;
        }
        const opened = page && isCurrent() ? await page.open({ avatarId, section, isCurrent }) : false;
        if (isCurrent() && !opened && !page?.hasDetail?.() && !hasOpenDetail()) {
            globalThis.SillyBunnyShell?.releasePersonaEditor?.();
            if (page) globalThis.SillyBunnyShell?.openTab?.('characters', 'editor');
        }
        return opened;
    } finally {
        clearTimeout(timer);
    }
}
