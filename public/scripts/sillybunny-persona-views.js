/**
 * The persona list and the persona editor, which are pages of their own, as the one adapter that `personas.js` takes: it
 * skips SillyTavern's own persona panel while a view is registered, and reports what changed.
 */

import { eventSource, event_types } from './events.js';
import { setPersonaEditorAdapter } from './personas.js';
import { getCurrentUserHandle } from './user.js';

/**
 * @typedef {'states'|'persona'|'avatar'|'list'} PersonaChange `states` covers the persona in use, the default and the locks.
 * @typedef {object} PersonaView
 * @property {() => boolean} isOpen Whether the user sees it.
 * @property {(change: PersonaChange, avatarId?: string) => Promise<void>|void} refresh
 */

/** @type {Set<PersonaView>} */
const views = new Set();
/** @type {(() => void)[]} */
let subscriptions = [];

const avatarIdOf = payload => typeof payload === 'string' ? payload : payload?.avatarId;

export function personaDraftKey(avatarId) {
    return `sb-persona-editor-draft-${getCurrentUserHandle() || 'default'}-${encodeURIComponent(avatarId || 'new-persona')}`;
}

function refresh(change, avatarId) {
    return Promise.all([...views].map(view => view.refresh(change, avatarId)));
}

function connect() {
    setPersonaEditorAdapter({ isOpen: () => [...views].some(view => view.isOpen()), refresh });
    const subscribe = (type, handler) => {
        eventSource.on(type, handler);
        subscriptions.push(() => eventSource.removeListener(type, handler));
    };
    // `personas.js` forwards PERSONA_UPDATED and a change of chat through the adapter, so neither is subscribed here.
    subscribe(event_types.PERSONA_CHANGED, () => refresh('states'));
    subscribe(event_types.PERSONA_RENAMED, payload => refresh('persona', avatarIdOf(payload)));
    subscribe(event_types.PERSONA_CREATED, payload => refresh('list', avatarIdOf(payload)));
    subscribe(event_types.PERSONA_DELETED, payload => {
        const avatarId = avatarIdOf(payload);
        if (avatarId) {
            try { localStorage.removeItem(personaDraftKey(avatarId)); } catch { /* Storage can be unavailable. */ }
        }
        return refresh('persona', avatarId);
    });
    subscribe(event_types.SETTINGS_UPDATED, () => refresh('persona'));
    if (typeof window !== 'undefined') {
        const onTagsChanged = () => { void refresh('persona'); };
        window.addEventListener('sb:tags-changed', onTagsChanged);
        subscriptions.push(() => window.removeEventListener('sb:tags-changed', onTagsChanged));
    }
}

export function registerPersonaView(view) {
    views.add(view);
    if (views.size === 1) connect();
    return () => {
        if (!views.delete(view) || views.size) return;
        for (const unsubscribe of subscriptions) unsubscribe();
        subscriptions = [];
        setPersonaEditorAdapter(null);
    };
}
